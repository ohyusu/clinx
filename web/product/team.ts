import {
  api,
  readBytes,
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
  requestId,
  setAccessToken,
  type ViewContext,
} from './ui.js';
import { workList, type WorkListPage } from './work-list.js';
import { renderDocument } from './reader.js';
import { acceptanceItems, teamTabs, type AcceptanceItem } from './team-scope.js';
import { openCandidateComparison } from './candidate-comparison.js';
import { formatProjectContext, type ProjectContext, type TeamContext } from './project-context.js';
import { memberAccessGuide } from './member-access.js';

type Role = 'maintainer' | 'contributor' | 'reviewer' | 'viewer';
interface Actor {
  id: string;
  name: string;
  role: Role;
}
interface Member extends Actor {
  status: 'active' | 'revoked';
  credentialVersion: number;
  updatedAt: string;
}
interface Identity {
  workspace: { id: string; name: string };
  member: Actor;
}
interface Selection {
  id: string;
  digest: string;
}
interface Requirement {
  id: string;
  title: string;
  outcome: string;
  acceptance: (string | AcceptanceItem)[];
  revision: number;
  contentRevision: number;
  createdAt: string;
  updatedAt: string;
  externalRef?: unknown;
  businessSource?: { system: string; reference: string; url?: string; observedVersion?: string };
}
interface CandidateComposition {
  candidate: Selection;
  components: { id: string; title: string; dependsOn: string[]; artifacts: string[] }[];
  artifacts: {
    id: string;
    teamArtifactId: string;
    name: string;
    mediaType: string;
    size: number;
    sha256: string;
    url: string;
    componentIds: string[];
  }[];
}
interface CandidateEvidence {
  contentDigest: string;
  taskDigest: string;
  adoption: { revision: string; digest: string };
  items: {
    acceptanceId: string;
    obligationId: string;
    disposition: 'satisfied' | 'unsatisfied' | 'unresolved';
    reason: string;
  }[];
  verification?: {
    receiptDigest: string;
    claim: string;
    applicability: 'current' | 'stale' | 'unknown';
    startedAt?: string;
    finishedAt?: string;
  };
}
interface Candidate extends Selection {
  requirementRevision: number;
  sourceRevision: string;
  artifactRevision: string;
  url: string;
  summary: string;
  composition?: CandidateComposition;
  evidence?: CandidateEvidence;
}
type Operation =
  | 'created'
  | 'revised'
  | 'candidate'
  | 'decision'
  | 'feedback'
  | 'responsibility'
  | 'feedback-handling';
interface CandidateReview {
  requirementRevision: number;
  appliesToCurrentRequirement: boolean;
  state: 'pending' | 'accepted' | 'needs-work' | 'inconclusive';
  pending: boolean;
  acceptedCount: number;
  totalCount: number;
  items: (AcceptanceItem & {
    decision: null | {
      id: string;
      digest: string;
      verdict: string;
      reason: string;
      actor: Actor;
      createdAt: string;
    };
  })[];
}
interface TeamEvent {
  id: string;
  sequence: number;
  kind: Operation;
  actor: Actor;
  createdAt: string;
  requirementRevision: number;
  data: Record<string, any>;
  appliesToCurrentRequirement: boolean;
  supersededBy: string | null;
  review?: CandidateReview;
}
interface Responsibility {
  owner: Actor | null;
  pendingHandoff:
    (Selection & { from: Actor; to: Actor; reason: string; createdAt: string }) | null;
}
interface WorkRow {
  requirement: Requirement;
  responsibility: Responsibility;
  summary: {
    openFeedbackCount: number;
    pendingCandidateCount: number;
    delivery?: {
      candidateId: string;
      state: 'pending' | 'accepted' | 'needs-work' | 'inconclusive';
      acceptedCount: number;
      totalCount: number;
    } | null;
  };
}
interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
interface Handling {
  feedback: Selection;
  state: 'received' | 'working' | 'addressed' | 'declined';
  summary: string;
  actor: Actor;
  createdAt: string;
  candidate?: Selection;
  appliesToCurrentRequirement: boolean;
}
interface HomeIntent {
  detail: string;
  project: string;
}
function isHomeIntent(value: unknown): value is HomeIntent {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as HomeIntent).detail === 'string' &&
    typeof (value as HomeIntent).project === 'string'
  );
}
interface Pending {
  requestId: string;
  requirementId: string;
  operation: Operation;
  actorId: string;
  form: string;
  draftKey?: string;
  draftSnapshot: FormDraft;
  request: { path: string; body: Record<string, unknown> };
  homeIntent?: HomeIntent;
  creationConfirmed?: boolean;
  projectAssignment?: {
    requestId: string;
    projectId: string;
    projectName: string;
    state: 'ready' | 'submitted';
  };
}
interface ProjectTarget extends ProjectContext {
  status: 'active' | 'archived';
  workIds: string[];
}
interface RequirementContextSnapshot {
  teamId: string;
  teamName: string;
  teamRevision: number;
  projectId: string;
  projectName: string;
  projectRevision: number | null;
  text: string;
}

interface Receipt extends Pending {
  revision: number;
  eventId: string;
}
interface Session {
  identity: Identity;
  credential: string;
}
interface SharedArtifact {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  sha256: string;
  createdAt: string;
  uploadedBy: Actor;
  preview: 'text' | 'download';
  href: string;
  contentHref: string;
}
interface ArtifactPending {
  requestId: string;
  actorId: string;
  name: string;
  mediaType: string;
  size: number;
  sha256: string;
  draftKey: string;
  requirementId: string;
}
const roles: Record<Role, string> = {
  maintainer: '管理员',
  contributor: '贡献者',
  reviewer: '审阅者',
  viewer: '只读成员',
};
const operationNames: Record<Operation, string> = {
  created: '创建需求',
  revised: '更新需求',
  candidate: '提交成果',
  decision: '审阅决定',
  feedback: '发表反馈',
  responsibility: '责任交接',
  'feedback-handling': '处理反馈',
};
const verdictNames: Record<string, string> = {
  accepted: '已确认此成果',
  'needs-work': '需要修改',
  inconclusive: '待进一步确认',
};
const handlingNames: Record<Handling['state'], string> = {
  received: '已收到',
  working: '处理中',
  addressed: '已提供修复成果',
  declined: '不采纳',
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
let mutationBusy = false;
const requirementPath = (id: string) => '/api/team/requirements/' + encodeURIComponent(id);
const requirementHref = (id: string) => '/app/team/requirements/' + encodeURIComponent(id);
const message = (error: unknown) =>
  error instanceof Error ? error.message : '操作未完成，请重试。';
const canWrite = (actor: Actor) => actor.role === 'maintainer' || actor.role === 'contributor';
const canReview = (actor: Actor) => actor.role === 'maintainer' || actor.role === 'reviewer';
const canFeedback = (actor: Actor) => actor.role !== 'viewer';
const excerpt = (text: string, length = 120) =>
  text.length > length ? text.slice(0, length) + '…' : text;
function credential(): string {
  try {
    return (
      sessionStorage.getItem('clinx-product-team-access') ||
      sessionStorage.getItem('clinx-team-token') ||
      ''
    );
  } catch {
    return '';
  }
}
function assertSession(ctx: ViewContext, session: Session): void {
  if (ctx.signal.aborted || credential() !== session.credential)
    throw new Error('页面或登录身份已经变化，请重新打开当前内容。');
}
function safeExternal(value?: string): string | null {
  if (!value || !/^https?:\/\//i.test(value) || /[\s\\\u0000-\u001f\u007f]/.test(value))
    return null;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
function prose(value: string): HTMLElement {
  const node = el('div', { className: 'prose' }, value || '尚未填写');
  node.style.whiteSpace = 'pre-wrap';
  return node;
}
function textInput(value = '', maxLength = 256): HTMLInputElement {
  return el('input', { className: 'input', value, maxLength });
}
function textArea(value = '', maxLength = 8192, rows = 5): HTMLTextAreaElement {
  return el('textarea', { className: 'input', rows, maxLength }, value);
}
function selected<T extends string>(entries: [T, string][], value: T): HTMLSelectElement {
  return el(
    'select',
    { className: 'input' },
    entries.map(([key, label]) => el('option', { value: key, selected: key === value }, label)),
  );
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
function mutationPath(id: string, operation: Operation): string {
  if (operation === 'created') return '/api/team/requirements';
  const suffix: Record<Exclude<Operation, 'created'>, string> = {
    revised: 'revisions',
    candidate: 'candidates',
    decision: 'decisions',
    feedback: 'feedback',
    responsibility: 'responsibility',
    'feedback-handling': 'feedback-handling',
  };
  return requirementPath(id) + '/' + suffix[operation];
}
function pendingKey(actor: Actor): string {
  return 'clinx-team-pending:' + actor.id;
}
function readPending(actor: Actor): Pending | null {
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(pendingKey(actor));
  } catch {
    throw new Error('此浏览器无法保留提交状态。请启用会话存储后再提交。');
  }
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Pending;
    if (
      !uuid.test(value.requestId) ||
      value.actorId !== actor.id ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value.requirementId) ||
      !Object.hasOwn(operationNames, value.operation) ||
      typeof value.form !== 'string' ||
      !value.request ||
      value.request.path !== mutationPath(value.requirementId, value.operation) ||
      !value.request.body ||
      typeof value.request.body !== 'object' ||
      Array.isArray(value.request.body) ||
      value.request.body.requestId !== value.requestId ||
      (value.operation === 'created'
        ? (value.request.body.requirement as any)?.id !== value.requirementId
        : !Number.isSafeInteger(value.request.body.expectedRevision) ||
          Number(value.request.body.expectedRevision) < 1) ||
      !value.draftSnapshot ||
      typeof value.draftSnapshot !== 'object' ||
      Array.isArray(value.draftSnapshot) ||
      (value.homeIntent !== undefined &&
        (value.operation !== 'created' || !isHomeIntent(value.homeIntent))) ||
      (value.projectAssignment &&
        (value.operation !== 'created' ||
          !uuid.test(value.projectAssignment.requestId) ||
          !uuid.test(value.projectAssignment.projectId) ||
          typeof value.projectAssignment.projectName !== 'string' ||
          !['ready', 'submitted'].includes(value.projectAssignment.state) ||
          (value.creationConfirmed !== undefined && typeof value.creationConfirmed !== 'boolean')))
    )
      throw new Error();
    return value;
  } catch {
    throw new Error(
      '本机有一条无法读取的待确认提交。为保留它的核对线索，暂时无法再次提交；请联系服务维护者核对。',
    );
  }
}
function persistPending(actor: Actor, pending: Pending): void {
  const encoded = JSON.stringify(pending);
  try {
    sessionStorage.setItem(pendingKey(actor), encoded);
    if (sessionStorage.getItem(pendingKey(actor)) !== encoded) throw new Error();
  } catch {
    throw new Error('无法保留提交状态，本次尚未发送。请启用会话存储后重试。');
  }
}
function matchReceipt(receipt: any, pending: Pending): receipt is Receipt {
  return (
    !!receipt &&
    receipt.requestId === pending.requestId &&
    receipt.requirementId === pending.requirementId &&
    receipt.actorId === pending.actorId &&
    receipt.operation === pending.operation &&
    Number.isSafeInteger(receipt.revision) &&
    receipt.revision > 0 &&
    uuid.test(receipt.eventId)
  );
}
function clearPending(actor: Actor, pending: Pending): void {
  const current = readPending(actor);
  if (current?.requestId === pending.requestId) sessionStorage.removeItem(pendingKey(actor));
}
function pendingBlocked(actor: Actor): boolean {
  try {
    return mutationBusy || !!readPending(actor);
  } catch {
    return true;
  }
}
async function finishMutation(session: Session, pending: Pending): Promise<void> {
  if (credential() === session.credential) {
    if (pending.draftKey)
      await coordinateDraft(
        pending.draftKey,
        () => {
          if (credential() !== session.credential) return;
          if (
            JSON.stringify(readDraft(pending.draftKey!)) === JSON.stringify(pending.draftSnapshot)
          ) {
            clearDraft(pending.draftKey!);
            if (readDraft(pending.draftKey!))
              throw new Error('提交已保存，但本机草稿尚未清理。请继续核对原提交。');
          }
        },
        '提交已保存，但暂时无法核对本机草稿，请继续核对原提交。',
      );
    if (pending.operation === 'created' && pending.homeIntent)
      await coordinateDraft(
        'home-intent',
        () => {
          if (credential() !== session.credential) return;
          if (JSON.stringify(readDraft('home-intent')) === JSON.stringify(pending.homeIntent))
            clearDraft('home-intent');
        },
        '提交已保存，但暂时无法核对首页草稿，请继续核对原提交。',
      );
  }
  clearPending(session.identity.member, pending);
}
function projectRequirementHref(pending: Pending): string {
  return (
    requirementHref(pending.requirementId) +
    (pending.projectAssignment
      ? '?project=' + encodeURIComponent(pending.projectAssignment.projectId)
      : '')
  );
}
function projectAssignmentInput(pending: Pending) {
  const project = pending.projectAssignment!;
  return {
    requestId: project.requestId,
    projectId: project.projectId,
    workId: pending.requirementId,
    creationRequestId: pending.requestId,
  };
}
function verifyProjectAssignment(pending: Pending, result: any): void {
  if (
    result?.project?.id !== pending.projectAssignment?.projectId ||
    !Array.isArray(result.project.workIds) ||
    !result.project.workIds.includes(pending.requirementId)
  )
    throw new Error('项目归属回执与原需求不一致，请继续核对原请求。');
}
async function saveInitialProjectAssignment(
  ctx: ViewContext,
  session: Session,
  pending: Pending,
): Promise<void> {
  assertSession(ctx, session);
  if (!pending.creationConfirmed || !pending.projectAssignment)
    throw new Error('请先核对原需求的创建回执，再完成项目归属。');
  pending.projectAssignment.state = 'submitted';
  persistPending(session.identity.member, pending);
  const result = await api('/api/product/assignments', {
    method: 'POST',
    body: JSON.stringify(projectAssignmentInput(pending)),
  });
  verifyProjectAssignment(pending, result);
}
async function finishProjectCreation(
  ctx: ViewContext,
  session: Session,
  pending: Pending,
): Promise<void> {
  await finishMutation(session, pending);
  if (!ctx.signal.aborted && credential() === session.credential) {
    notify('需求已创建，项目归属操作已确认。', 'success');
    ctx.navigate(projectRequirementHref(pending));
  }
}
function projectCreationNotice(ctx: ViewContext, session: Session, pending: Pending): HTMLElement {
  const project = pending.projectAssignment!;
  const note = el(
    'p',
    { className: 'muted', role: 'status' },
    pending.creationConfirmed
      ? '需求已创建，归入“' + project.projectName + '”的结果尚未确认。请继续完成原需求的项目归属。'
      : '正在核对原需求是否创建成功。确认创建回执后，会继续归入“' +
          project.projectName +
          '”，不会重新创建需求。',
  );
  const controls = el('div', { className: 'actions' });
  const recoverCreation = button('恢复这次需求创建', async () => {
    recoverCreation.hidden = true;
    recoverCreation.disabled = true;
    check.disabled = true;
    retry.disabled = true;
    try {
      await sendPending(ctx, session, pending, true);
      if (!ctx.signal.aborted) {
        notify('原需求与项目归属已确认保存。', 'success');
        ctx.navigate(projectRequirementHref(pending));
      }
    } catch (error) {
      if (!ctx.signal.aborted) note.textContent = message(error);
    } finally {
      recoverCreation.disabled = false;
      check.disabled = false;
      retry.disabled = false;
    }
  });
  recoverCreation.hidden = true;
  const retry = button('继续原项目归属请求', async () => {
    assertSession(ctx, session);
    retry.disabled = true;
    check.disabled = true;
    try {
      await saveInitialProjectAssignment(ctx, session, pending);
      await finishProjectCreation(ctx, session, pending);
    } catch (error) {
      note.textContent = '需求已创建，项目归属尚未完成：' + message(error);
    } finally {
      retry.disabled = false;
      check.disabled = false;
    }
  });
  const check = button(
    pending.creationConfirmed ? '核对项目归属' : '核对创建并完成归属',
    async () => {
      assertSession(ctx, session);
      check.disabled = true;
      retry.disabled = true;
      try {
        if (!pending.creationConfirmed) {
          const receipt = await api<Receipt>(
            requirementPath(pending.requirementId) + '/requests/' + pending.requestId,
            { signal: ctx.signal },
          );
          assertSession(ctx, session);
          if (!matchReceipt(receipt, pending))
            throw new Error('创建回执与原提交不一致，请保留当前输入并联系维护者核对。');
          pending.creationConfirmed = true;
          persistPending(session.identity.member, pending);
        }
        if (project.state === 'ready') {
          await saveInitialProjectAssignment(ctx, session, pending);
          await finishProjectCreation(ctx, session, pending);
          return;
        }
        try {
          const observed = await api(
            '/api/product/requests/' + encodeURIComponent(project.requestId),
            {
              signal: ctx.signal,
            },
          );
          assertSession(ctx, session);
          if (observed.state === 'committed') {
            verifyProjectAssignment(pending, observed.result);
            await finishProjectCreation(ctx, session, pending);
            return;
          }
          if (observed.state !== 'not_committed')
            throw new Error('项目归属状态无法确认，请保留原请求继续核对。');
          note.textContent =
            '需求已创建，已找到原项目归属请求，尚未完成保存。可以继续完成同一条归属请求。';
        } catch (error) {
          if ((error as any)?.status !== 404) throw error;
          note.textContent =
            '需求已创建，暂未读到项目归属回执。可以稍后再核对，或继续同一条归属请求；不会再次创建需求。';
        }
        controls.replaceChildren(
          check,
          retry,
          link('查看已创建需求', projectRequirementHref(pending), 'button secondary'),
        );
      } catch (error) {
        const absent = !pending.creationConfirmed && (error as any)?.status === 404;
        recoverCreation.hidden = !absent;
        note.textContent = absent
          ? '尚未读到原需求的创建回执。可恢复同一次创建，保持原需求身份与项目；不会另建需求。'
          : pending.creationConfirmed
            ? '需求已创建，项目归属尚未完成：' + message(error)
            : '创建结果尚未确认，原提交仍然保留：' + message(error);
      } finally {
        check.disabled = false;
        retry.disabled = false;
      }
    },
  );
  controls.append(
    check,
    recoverCreation,
    link('查看原需求', projectRequirementHref(pending), 'button secondary'),
  );
  return el(
    'section',
    { className: 'panel status', role: 'status' },
    el('h3', {}, '继续完成项目内创建'),
    note,
    controls,
  );
}
function pendingResultHref(pending: Pending): string {
  const body = pending.request.body as any;
  const selected = body.decision?.candidate || body.feedback?.candidate;
  if (typeof selected?.id === 'string' && /^[a-f0-9]{64}$/.test(selected?.digest || ''))
    return (
      requirementHref(pending.requirementId) +
      '?' +
      new URLSearchParams({
        tab: pending.operation === 'decision' ? 'results' : 'feedback',
        candidate: selected.id,
        candidateDigest: selected.digest,
      })
    );
  return requirementHref(pending.requirementId);
}
export function pendingNotice(ctx: ViewContext, session: Session): HTMLElement | null {
  assertSession(ctx, session);
  const actor = session.identity.member;
  let pending: Pending | null;
  try {
    pending = readPending(actor);
  } catch (error) {
    return el(
      'section',
      { className: 'panel error', role: 'alert' },
      el('h3', {}, '提交状态需要核对'),
      el('p', {}, message(error)),
    );
  }
  if (!pending) return null;
  if (pending.projectAssignment) return projectCreationNotice(ctx, session, pending);
  const note = el(
    'p',
    { className: 'muted' },
    '上一次“' +
      operationNames[pending.operation] +
      '”尚未确认结果。核对完成后即可继续提交；输入仍保留在本机。',
  );
  const recover = button('恢复这次提交', async () => {
    recover.hidden = true;
    recover.disabled = true;
    check.disabled = true;
    try {
      await sendPending(ctx, session, pending!, true);
      if (!ctx.signal.aborted) {
        notify('原提交已确认保存。', 'success');
        ctx.navigate(pendingResultHref(pending!));
        ctx.refresh();
      }
    } catch (error) {
      if (!ctx.signal.aborted) note.textContent = message(error);
    } finally {
      recover.disabled = false;
      check.disabled = false;
    }
  });
  recover.hidden = true;
  const check = button('核对提交结果', async () => {
    assertSession(ctx, session);
    check.disabled = true;
    recover.disabled = true;
    try {
      const result = await api<Receipt>(
        requirementPath(pending!.requirementId) + '/requests/' + pending!.requestId,
        { signal: ctx.signal },
      );
      assertSession(ctx, session);
      if (!matchReceipt(result, pending!))
        throw new Error('服务返回的回执与原提交不一致，请保留当前状态并联系维护者核对。');
      await finishMutation(session, pending!);
      notify('提交已确认保存。', 'success');
      ctx.navigate(pendingResultHref(pending!));
      ctx.refresh();
    } catch (error) {
      if (!ctx.signal.aborted) {
        const absent = (error as any)?.status === 404;
        note.textContent = absent
          ? '尚未读到原提交回执。可以继续核对，或明确恢复同一次提交；操作身份和内容保持不变，服务会核对是否已保存。'
          : message(error);
        recover.hidden = !absent;
      }
    } finally {
      check.disabled = false;
      recover.disabled = false;
    }
  });
  return el(
    'section',
    { className: 'panel status', role: 'status' },
    el('h3', {}, '有一条提交等待确认'),
    note,
    el(
      'div',
      { className: 'actions' },
      check,
      recover,
      link('查看原需求', requirementHref(pending.requirementId), 'button secondary'),
    ),
  );
}
async function mutate(
  ctx: ViewContext,
  session: Session,
  requirementId: string,
  operation: Operation,
  form: string,
  draftKey: string,
  draft: FormDraft,
  path: string,
  body: Record<string, unknown>,
  initialProject?: Pick<ProjectTarget, 'id' | 'name'>,
  homeIntent?: HomeIntent,
): Promise<void> {
  assertSession(ctx, session);
  const actor = session.identity.member;
  if (mutationBusy || readPending(actor)) throw new Error('请先核对上一条提交结果，再继续操作。');
  const pending: Pending = {
    requestId: requestId(),
    requirementId,
    operation,
    actorId: actor.id,
    form,
    draftKey,
    draftSnapshot: JSON.parse(JSON.stringify(draft)),
    request: { path, body: JSON.parse(JSON.stringify({ ...body, requestId: '' })) },
    ...(operation === 'created' && homeIntent ? { homeIntent } : {}),
    ...(initialProject
      ? {
          projectAssignment: {
            requestId: requestId(),
            projectId: initialProject.id,
            projectName: initialProject.name,
            state: 'ready' as const,
          },
        }
      : {}),
  };
  if (path !== mutationPath(requirementId, operation)) throw new Error('提交入口与操作不一致。');
  pending.request.body.requestId = pending.requestId;
  persistPending(actor, pending);
  await sendPending(ctx, session, pending);
}
async function sendPending(
  ctx: ViewContext,
  session: Session,
  pending: Pending,
  recovering = false,
): Promise<void> {
  assertSession(ctx, session);
  const actor = session.identity.member;
  const current = readPending(actor);
  if (mutationBusy || JSON.stringify(current) !== JSON.stringify(pending))
    throw new Error('原提交状态已经变化，请先核对当前保留的请求。');
  mutationBusy = true;
  try {
    // An explicit recovery sends the same saved identity and body. The server
    // reconciles its input digest under the requirement lock before checking CAS.
    const result = await api<{ receipt: Receipt }>(pending.request.path, {
      method: 'POST',
      body: JSON.stringify(pending.request.body),
    });
    if (!matchReceipt(result.receipt, pending))
      throw new Error('服务尚未返回可核对的回执，请先核对提交结果。');
    if (pending.projectAssignment) {
      pending.creationConfirmed = true;
      persistPending(actor, pending);
      await saveInitialProjectAssignment(ctx, session, pending);
    }
    await finishMutation(session, pending);
  } catch (error) {
    const rejection = error as { status?: number; data?: { error?: { code?: string } } };
    // A recovery rejection says nothing about the earlier attempt, which may
    // still be preparing or committing. Keep its identity for the next inspection.
    if (
      !recovering &&
      !pending.creationConfirmed &&
      typeof rejection.data?.error?.code === 'string' &&
      rejection.data.error.code ===
        (
          {
            400: 'invalid_request',
            401: 'unauthorized',
            403: 'forbidden',
            404: 'not_found',
            409: 'conflict',
            413: 'too_large',
            423: 'busy',
          } as Record<number, string>
        )[rejection.status || 0]
    )
      clearPending(actor, pending);
    throw error;
  } finally {
    mutationBusy = false;
  }
}
interface FormDraft {
  [name: string]: any;
}
function draftDialog(
  ctx: ViewContext,
  session: Session,
  title: string,
  key: string,
  defaults: FormDraft,
): {
  modal: ReturnType<typeof openDialog>;
  draft: FormDraft;
  save: () => void;
  error: HTMLElement;
  bind: (name: string, input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) => void;
  submit: (
    label: string,
    action: () => Promise<void>,
    available?: () => boolean,
  ) => HTMLButtonElement;
} {
  const modal = scopedDialog(ctx, title);
  const draft = { ...defaults, ...(readDraft<FormDraft>(key) || {}) };
  const error = el('div', { className: 'error', role: 'alert' });
  const save = () => saveDraft(key, draft);
  const bind = (
    name: string,
    input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  ) => {
    input.value = String(draft[name] ?? '');
    input.addEventListener('input', () => {
      draft[name] = input.value;
      save();
    });
    input.addEventListener('change', () => {
      draft[name] = input.value;
      save();
    });
  };
  const pending = pendingNotice(ctx, session);
  if (pending) modal.body.append(pending);
  modal.body.append(
    el(
      'p',
      { className: 'muted' },
      readDraft(key)
        ? '已恢复本机草稿。关闭后可以继续编辑。'
        : '输入会保留为本机草稿，提交成功后才会与团队共享。',
    ),
  );
  const submit = (
    label: string,
    action: () => Promise<void>,
    available: () => boolean = () => true,
  ) => {
    let conflicted = false;
    let submitting = false;
    const submitButton = button(
      label,
      async () => {
        if (submitting || pendingBlocked(session.identity.member)) {
          error.textContent = '请先核对上一条提交结果。';
          return;
        }
        if (!available()) return;
        submitting = true;
        const editable = Array.from(
          modal.dialog.querySelectorAll<
            HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement
          >('input, textarea, select, .dialog-body button, .dialog-footer button'),
        ).map((control) => ({ control, disabled: control.disabled }));
        for (const item of editable) item.control.disabled = true;
        submitButton.disabled = true;
        error.replaceChildren();
        save();
        try {
          assertSession(ctx, session);
          await action();
          if (!ctx.signal.aborted) {
            modal.close();
            notify('已保存到团队。', 'success');
            ctx.refresh();
          }
        } catch (failure) {
          conflicted = (failure as any)?.status === 409;
          error.replaceChildren(el('p', {}, message(failure)));
          const notice = pendingNotice(ctx, session);
          if (notice) error.append(notice);
          if (conflicted)
            error.append(
              button(
                '查看最新内容，保留草稿',
                () => {
                  modal.close();
                  ctx.refresh();
                },
                'button secondary',
              ),
            );
        } finally {
          submitting = false;
          for (const item of editable) item.control.disabled = item.disabled;
          updateSubmit();
        }
      },
      'button primary',
    );
    const updateSubmit = () => {
      submitButton.disabled =
        submitting || conflicted || pendingBlocked(session.identity.member) || !available();
    };
    modal.dialog.addEventListener('change', updateSubmit);
    updateSubmit();
    modal.body.append(error);
    modal.footer.append(
      button('保存草稿并关闭', () => {
        save();
        modal.close();
      }),
      submitButton,
    );
    return submitButton;
  };
  return { modal, draft, save, error, bind, submit };
}
function requireText(value: unknown, label: string): string {
  const text = String(value || '').trim();
  if (!text) throw new Error('请填写' + label + '。');
  return text;
}

const artifactLimit = 8 * 1024 * 1024;
const artifactUploadKey = (session: Session) =>
  'team-artifact-upload:' + session.identity.workspace.id + ':' + session.identity.member.id;
function artifactIdFromUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.origin !== location.origin || url.search || url.hash) return null;
    const match = /^\/app\/team\/artifacts\/([a-f0-9-]{36})$/.exec(url.pathname);
    return match?.[1] && uuid.test(match[1]) ? match[1] : null;
  } catch {
    return null;
  }
}
function isLoopback(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      /^127\./.test(host) ||
      ['[::1]', '::1', '[::]', '::', '0.0.0.0'].includes(host)
    );
  } catch {
    return false;
  }
}
function artifactValid(value: SharedArtifact, pending?: ArtifactPending): boolean {
  return (
    !!value &&
    uuid.test(value.id) &&
    /^[a-f0-9]{64}$/.test(value.sha256) &&
    Number.isSafeInteger(value.size) &&
    value.size >= 0 &&
    value.size <= artifactLimit &&
    value.href === '/app/team/artifacts/' + value.id &&
    value.contentHref === '/api/product/artifacts/' + value.id + '/content' &&
    (!pending ||
      (value.id === pending.requestId &&
        value.sha256 === pending.sha256 &&
        value.size === pending.size &&
        value.name === pending.name &&
        value.uploadedBy.id === pending.actorId))
  );
}
async function byteDigest(bytes: ArrayBuffer): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}
function byteSize(size: number): string {
  return size >= 1024 * 1024
    ? (size / 1024 / 1024).toFixed(1) + ' MiB'
    : size >= 1024
      ? (size / 1024).toFixed(1) + ' KiB'
      : size + ' B';
}
function finishArtifactUpload(
  session: Session,
  pending: ArtifactPending,
  artifact: SharedArtifact,
): void {
  if (!artifactValid(artifact, pending))
    throw new Error('服务返回的附件与原上传内容不一致，请保留提交状态并核对。');
  if (credential() !== session.credential)
    throw new Error('登录身份已经变化。请使用原身份核对附件上传结果。');
  const draft = readDraft<FormDraft>(pending.draftKey) || {};
  saveDraft(pending.draftKey, {
    ...draft,
    uploadedArtifact: artifact,
    url: new URL(artifact.href, location.origin).href,
    artifactRevision: 'sha256:' + artifact.sha256,
    sourceRevision: draft.sourceRevision || 'file-sha256:' + artifact.sha256,
    summary: draft.summary || artifact.name,
  });
  if (readDraft<FormDraft>(pending.draftKey)?.uploadedArtifact?.id !== artifact.id)
    throw new Error('附件已上传，但本机无法保留成果草稿。请保留上传回执并再次核对。');
  if (readDraft<ArtifactPending>(artifactUploadKey(session))?.requestId === pending.requestId)
    clearDraft(artifactUploadKey(session));
}
async function sendArtifact(
  session: Session,
  pending: ArtifactPending,
  bytes: ArrayBuffer,
): Promise<SharedArtifact> {
  if (credential() !== session.credential)
    throw new Error('登录身份已经变化，请使用原身份继续上传。');
  if (bytes.byteLength !== pending.size || (await byteDigest(bytes)) !== pending.sha256)
    throw new Error('所选文件与原上传内容不同，请重新选择原文件。');
  const result = await api<{ artifact: SharedArtifact }>(
    '/api/product/artifacts/' + pending.requestId,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Clinx-File-Name': encodeURIComponent(pending.name),
        'X-Clinx-Media-Type': pending.mediaType,
      },
      body: bytes,
    },
  );
  finishArtifactUpload(session, pending, result.artifact);
  return result.artifact;
}
function artifactPendingNotice(ctx: ViewContext, session: Session): HTMLElement | null {
  const pending = readDraft<ArtifactPending>(artifactUploadKey(session));
  if (!pending) return null;
  if (
    !uuid.test(pending.requestId) ||
    !/^[a-f0-9]{64}$/.test(pending.sha256) ||
    pending.actorId !== session.identity.member.id
  )
    return el(
      'section',
      { className: 'panel error' },
      '附件上传状态无法读取，请保留本机记录并联系维护者核对。',
    );
  const state = el(
    'p',
    { className: 'muted', role: 'status' },
    '“' + pending.name + '”的上传结果尚未确认。核对后可继续关联到成果。',
  );
  const file = el('input', {
    type: 'file',
    className: 'input',
    'aria-label': '重新选择原上传文件',
  });
  const retryPanel = el(
    'div',
    { className: 'stack', hidden: true },
    field('重新选择原文件', file, '会核对文件名、大小和完整内容；仍使用原上传标识。'),
  );
  const retry = button('重试原文件上传', async () => {
    assertSession(ctx, session);
    const chosen = file.files?.[0];
    if (!chosen || chosen.name !== pending.name || chosen.size !== pending.size) {
      state.textContent = '请选择与原上传名称和大小相同的文件。';
      return;
    }
    retry.disabled = true;
    try {
      await sendArtifact(session, pending, await chosen.arrayBuffer());
      if (!ctx.signal.aborted) {
        notify('附件已存入团队，重新打开“提交成果”即可继续。', 'success');
        ctx.refresh();
      }
    } catch (error) {
      state.textContent = message(error);
    } finally {
      retry.disabled = false;
    }
  });
  retryPanel.append(retry);
  const check = button('核对附件上传', async () => {
    assertSession(ctx, session);
    check.disabled = true;
    try {
      const receipt = await api<{
        state: 'committed' | 'not_committed';
        artifact?: SharedArtifact;
      }>('/api/product/artifacts/requests/' + pending.requestId, { signal: ctx.signal });
      if (receipt.state === 'committed' && receipt.artifact) {
        finishArtifactUpload(session, pending, receipt.artifact);
        notify('附件已存入团队，提交成果草稿已经恢复。', 'success');
        ctx.refresh();
      } else if (receipt.state === 'not_committed') {
        state.textContent = '已确认原上传尚未完成。选择同一文件后可以继续上传。';
        retryPanel.hidden = false;
      } else throw new Error('附件回执暂时无法确认，请稍后重试。');
    } catch (error) {
      state.textContent =
        (error as any)?.status === 404
          ? '暂未找到上传回执。可以继续核对，或选择同一文件重试原上传。'
          : message(error);
      if ((error as any)?.status === 404) retryPanel.hidden = false;
    } finally {
      check.disabled = false;
    }
  });
  return el(
    'section',
    { className: 'panel status' },
    el('h3', {}, '有一份附件等待确认'),
    state,
    check,
    retryPanel,
  );
}
function candidateArtifactHref(
  candidate: Candidate,
  requirementId: string,
  artifactId: string,
): string {
  return (
    '/app/team/artifacts/' +
    encodeURIComponent(artifactId) +
    '?requirement=' +
    encodeURIComponent(requirementId) +
    '&candidate=' +
    encodeURIComponent(candidate.id) +
    '&candidateDigest=' +
    encodeURIComponent(candidate.digest)
  );
}
function candidateContainsArtifact(candidate: Candidate, artifact: SharedArtifact): boolean {
  if (candidate.composition)
    return candidate.composition.artifacts.some(
      (item) =>
        item.teamArtifactId === artifact.id &&
        item.sha256 === artifact.sha256 &&
        item.size === artifact.size &&
        item.mediaType === artifact.mediaType,
    );
  return artifactIdFromUrl(candidate.url) === artifact.id;
}
function candidateReference(candidate: Candidate, requirementId: string): HTMLElement {
  if (candidate.composition) {
    const composition = candidate.composition;
    const list = el(
      'section',
      { className: 'delivery-composition' },
      el(
        'div',
        { className: 'section-heading' },
        el('h3', {}, '本次交付内容'),
        badge(
          composition.artifacts.length + ' 份文件 · ' + composition.components.length + ' 个组件',
        ),
      ),
    );
    const names = new Map(composition.components.map((item) => [item.id, item.title]));
    const files = el('div', { className: 'delivery-file-list' });
    for (const artifact of composition.artifacts) {
      files.append(
        el(
          'div',
          { className: 'delivery-file-row' },
          el(
            'div',
            {},
            el('strong', {}, artifact.name),
            el(
              'p',
              { className: 'muted' },
              byteSize(artifact.size) +
                ' · ' +
                artifact.componentIds.map((id) => names.get(id) || id).join('、'),
            ),
          ),
          link(
            '阅读 ' + artifact.name,
            candidateArtifactHref(candidate, requirementId, artifact.teamArtifactId),
            'button secondary',
          ),
        ),
      );
    }
    list.append(files);
    if (composition.components.length > 1)
      list.append(
        el(
          'details',
          {},
          el('summary', {}, '组件与依赖'),
          el(
            'ul',
            {},
            ...composition.components.map((component) =>
              el(
                'li',
                {},
                component.title,
                component.dependsOn.length
                  ? ' · 依赖 ' + component.dependsOn.map((id) => names.get(id) || id).join('、')
                  : '',
                ' · ' + component.artifacts.length + ' 份已包含文件',
              ),
            ),
          ),
        ),
      );
    return list;
  }
  const id = artifactIdFromUrl(candidate.url);
  if (id)
    return el(
      'div',
      { className: 'actions' },
      badge('团队保存的附件', 'green'),
      link(
        '阅读附件',
        '/app/team/artifacts/' +
          id +
          '?requirement=' +
          encodeURIComponent(requirementId) +
          '&candidate=' +
          encodeURIComponent(candidate.id) +
          '&candidateDigest=' +
          encodeURIComponent(candidate.digest),
        'button secondary',
      ),
    );
  if (isLoopback(candidate.url))
    return el(
      'section',
      { className: 'panel status' },
      el('strong', {}, '此历史成果指向个人本机'),
      el(
        'p',
        { className: 'muted' },
        '团队成员无法通过该地址访问原文件。请上传文件到团队，或提交共享系统中的稳定链接。',
      ),
    );
  return el(
    'div',
    { className: 'stack' },
    el(
      'div',
      { className: 'actions' },
      badge('外部成果引用'),
      safeExternal(candidate.url) ? link('打开外部成果', candidate.url, 'button secondary') : null,
    ),
    el('small', { className: 'muted' }, '内容与权限由来源系统管理；链接内容可能更新。'),
  );
}
async function renderArtifact(ctx: ViewContext, session: Session, id: string): Promise<void> {
  const result = await api<{ artifact: SharedArtifact }>(
    '/api/product/artifacts/' + encodeURIComponent(id),
    { signal: ctx.signal },
  );
  if (ctx.signal.aborted) return;
  const artifact = result.artifact;
  if (!artifactValid(artifact) || artifact.id !== id)
    throw new Error('附件元数据不一致，暂时无法阅读。');
  const state = el('p', { className: 'muted', role: 'status' }, '正在读取并核对完整附件…');
  const reader = el('section', { className: 'panel reader' }, state);
  const context = el('section', { className: 'candidate-context' });
  const back = el(
    'div',
    { className: 'actions' },
    link('← 团队需求', '/app/team/requirements', 'row-link'),
  );
  const download = button('下载原文件', () => undefined, 'button primary');
  download.disabled = true;
  ctx.content.replaceChildren(
    back,
    pageHeader(
      artifact.name,
      byteSize(artifact.size) +
        ' · ' +
        artifact.uploadedBy.name +
        ' · ' +
        formatDate(artifact.createdAt),
      [download],
    ),
    el('div', { className: 'actions' }, badge('保存在团队', 'green'), badge('固定内容')),
    context,
    reader,
    el(
      'details',
      { className: 'panel' },
      el('summary', {}, '内容校验信息'),
      el('p', { className: 'meta' }, 'SHA-256: ' + artifact.sha256),
      el('p', { className: 'muted' }, artifact.mediaType),
    ),
  );
  const requirementId = ctx.query.get('requirement');
  const candidateId = ctx.query.get('candidate');
  const digest = ctx.query.get('candidateDigest');
  const resolveContext = async () => {
    if (!requirementId && !candidateId && !digest) return;
    try {
      if (!requirementId || !candidateId || !digest || !/^[a-f0-9]{64}$/.test(digest))
        throw new Error('成果来源信息不完整，当前独立阅读此附件。');
      const [observed, detail] = await Promise.all([
        api<{ requirementId: string; event: TeamEvent }>(
          requirementPath(requirementId) +
            '/candidates/' +
            encodeURIComponent(candidateId) +
            '?digest=' +
            encodeURIComponent(digest),
          { signal: ctx.signal },
        ),
        api<{ requirement: Requirement }>(requirementPath(requirementId), { signal: ctx.signal }),
      ]);
      if (ctx.signal.aborted) return;
      const candidate = observed.event.data as unknown as Candidate;
      if (
        observed.requirementId !== requirementId ||
        detail.requirement.id !== requirementId ||
        candidate.id !== candidateId ||
        candidate.digest !== digest ||
        !candidateContainsArtifact(candidate, artifact)
      )
        throw new Error('此附件与指定成果版本不一致，当前独立阅读此附件。');
      const href =
        requirementHref(requirementId) +
        '?tab=results&candidate=' +
        encodeURIComponent(candidate.id) +
        '&candidateDigest=' +
        encodeURIComponent(candidate.digest);
      back.replaceChildren(link('← ' + detail.requirement.title + ' · 此版成果', href, 'row-link'));
      const current =
        observed.event.appliesToCurrentRequirement &&
        !observed.event.supersededBy &&
        candidate.requirementRevision === detail.requirement.contentRevision;
      context.replaceChildren(
        el(
          'div',
          { className: 'actions' },
          badge('需求 v' + candidate.requirementRevision, current ? 'blue' : 'neutral'),
          badge('成果 ' + candidate.digest.slice(0, 12)),
          !current ? badge('历史版本') : null,
          current && canFeedback(session.identity.member)
            ? button('对此版成果提反馈', () =>
                feedbackEditor(ctx, session, detail.requirement, candidate),
              )
            : null,
          link('返回此版成果与验收', href, 'button secondary'),
        ),
        el('p', { className: 'muted' }, candidate.summary),
        el(
          'details',
          {},
          el('summary', {}, '查看此版成果身份'),
          el('p', { className: 'meta' }, '候选标识：' + candidate.id),
          el('p', { className: 'meta' }, '完整内容摘要：' + candidate.digest),
          el('p', { className: 'meta' }, '来源版本：' + candidate.sourceRevision),
          el('p', { className: 'meta' }, '成果版本：' + candidate.artifactRevision),
        ),
      );
    } catch (error) {
      if (!ctx.signal.aborted)
        context.replaceChildren(
          el('p', { className: 'notice' }, message(error)),
          button('重新核对来源', resolveContext),
        );
    }
  };
  const contextRead = resolveContext();
  const bytes = await readBytes(artifact.contentHref, ctx.signal);
  if (ctx.signal.aborted) return;
  if (bytes.byteLength !== artifact.size || (await byteDigest(bytes)) !== artifact.sha256)
    throw new Error('附件内容与保存版本不一致，已停止阅读和下载，请联系维护者核对。');
  const objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  ctx.signal.addEventListener('abort', () => URL.revokeObjectURL(objectUrl), { once: true });
  download.disabled = false;
  download.onclick = () => {
    const anchor = el('a', { href: objectUrl, download: artifact.name });
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  };
  const rendered = await renderDocument({
    name: artifact.name,
    mediaType: artifact.mediaType,
    bytes,
    signal: ctx.signal,
  });
  if (!ctx.signal.aborted) reader.replaceChildren(rendered);
  await contextRead;
}

function criteriaEditor(
  form: ReturnType<typeof draftDialog>,
  key: string,
): { element: HTMLElement; append: (values: string[]) => number } {
  const restored = readDraft<FormDraft>(key);
  const wrapper = el('div', { className: 'criteria-editor' });
  if (restored && typeof restored.acceptance === 'string' && !Array.isArray(restored.criteria)) {
    form.draft.criteria = restored.acceptance
      .split('\n')
      .map((text: string) => text.trim())
      .filter(Boolean)
      .map((text: string) => ({ id: requestId(), text }));
    delete form.draft.acceptance;
    form.save();
    form.modal.body.append(
      el(
        'p',
        { className: 'notice' },
        '已恢复旧版文字草稿；其中各条将作为新标准保存，请对照当前内容后确认。',
      ),
    );
  }
  if (!Array.isArray(form.draft.criteria)) form.draft.criteria = [];
  const draw = () => {
    wrapper.replaceChildren();
    const rows = form.draft.criteria as AcceptanceItem[];
    rows.forEach((item, index) => {
      const input = textArea(item.text, 2048, 2);
      input.setAttribute('aria-label', '第 ' + (index + 1) + ' 条验收标准');
      input.addEventListener('input', () => {
        item.text = input.value;
        form.save();
      });
      const move = (direction: number) => {
        const next = index + direction;
        if (next < 0 || next >= rows.length) return;
        [rows[index], rows[next]] = [rows[next]!, rows[index]!];
        form.save();
        draw();
      };
      const up = button('上移', () => move(-1), 'button quiet');
      const down = button('下移', () => move(1), 'button quiet');
      up.disabled = index === 0;
      down.disabled = index === rows.length - 1;
      up.setAttribute('aria-label', '上移第 ' + (index + 1) + ' 条');
      down.setAttribute('aria-label', '下移第 ' + (index + 1) + ' 条');
      const remove = button(
        '移除',
        () => {
          rows.splice(index, 1);
          form.save();
          draw();
        },
        'button quiet',
      );
      remove.setAttribute('aria-label', '移除第 ' + (index + 1) + ' 条');
      wrapper.append(
        el(
          'div',
          { className: 'criteria-editor-row' },
          el('span', { className: 'muted' }, index + 1),
          input,
          el('div', { className: 'criteria-editor-actions' }, up, down, remove),
        ),
      );
    });
    const add = button('＋ 添加验收标准', () => {
      rows.push({ id: requestId(), text: '' });
      form.save();
      draw();
      wrapper
        .querySelectorAll<HTMLTextAreaElement>('textarea')
        .item(rows.length - 1)
        ?.focus();
    });
    add.disabled = rows.length >= 128;
    wrapper.append(add);
  };
  draw();
  return {
    element: wrapper,
    append(values) {
      const rows = form.draft.criteria as AcceptanceItem[];
      const existing = new Set(rows.map((item) => item.text.trim()));
      const additions = [...new Set(values.map((value) => value.trim()).filter(Boolean))].filter(
        (value) => !existing.has(value),
      );
      if (rows.length + additions.length > 128 || additions.some((value) => value.length > 2048))
        throw new Error('验收标准最多 128 条，每条不超过 2048 字。请先整理当前清单。');
      if (additions.length) {
        rows.push(...additions.map((text) => ({ id: requestId(), text })));
        form.save();
        draw();
      }
      return additions.length;
    },
  };
}

export async function readTeamSession(ctx: ViewContext): Promise<Session> {
  const originalCredential = credential();
  const identity = await api<Identity>('/api/team/me', { signal: ctx.signal });
  const session = { identity, credential: originalCredential };
  assertSession(ctx, session);
  return session;
}

export async function createTeamWork(
  ctx: ViewContext,
  initial?: { title?: string; detail?: string },
): Promise<void> {
  if (ctx.mode !== 'team') throw new Error('请在团队空间创建团队需求。');
  const session = await readTeamSession(ctx);
  if (!canWrite(session.identity.member))
    throw new Error('当前身份没有创建团队需求的权限。输入尚未提交。');
  await requirementEditor(ctx, session, undefined, initial);
}

async function requirementEditor(
  ctx: ViewContext,
  session: Session,
  requirement?: Requirement,
  initial?: { title?: string; detail?: string },
): Promise<void> {
  const actor = session.identity.member;
  if (!canWrite(actor)) return;
  let project: ProjectTarget | undefined;
  const projectId = !requirement ? ctx.query.get('project') : null;
  if (projectId && projectId !== 'unassigned') {
    const observed = await api<{ project: ProjectTarget }>(
      '/api/product/projects/' + encodeURIComponent(projectId),
      { signal: ctx.signal },
    );
    assertSession(ctx, session);
    if (observed.project.id !== projectId)
      throw new Error('当前项目无法创建需求，请返回项目列表核对。');
    project = observed.project;
  }
  const key =
    'team:' +
    actor.id +
    ':requirement:' +
    (requirement?.id || (project ? 'new:project:' + project.id : 'new'));
  // New goals share the home editor. Keep existing team drafts on their
  // original recovery path, and retain the reviewed project/session binding.
  if (ctx.mode === 'team' && !requirement && !initial && !readDraft(key)) {
    const query = new URLSearchParams({ compose: '1' });
    if (project) query.set('project', project.id);
    else if (projectId === 'unassigned') query.set('project', 'unassigned');
    ctx.navigate('/app?' + query);
    return;
  }
  let projects: ProjectTarget[] = [];
  let projectUnavailable = false;
  const restoredDraft = readDraft<FormDraft>(key);
  const homeIntent = !requirement && initial && !restoredDraft ? readDraft('home-intent') : null;
  const adoptedHomeIntent =
    isHomeIntent(homeIntent) &&
    homeIntent.detail === initial?.detail &&
    homeIntent.project === (projectId === 'unassigned' ? '' : projectId || '')
      ? homeIntent
      : undefined;
  const existingSource = requirement?.businessSource;
  const form = draftDialog(ctx, session, requirement ? '编辑需求' : '创建团队需求', key, {
    id: requirement?.id || requestId(),
    basis: requirement?.contentRevision || 0,
    title: requirement?.title || initial?.title || '',
    outcome: requirement?.outcome || initial?.detail || '',
    criteria: requirement ? acceptanceItems(requirement) : [],
    useProjectContext: false,
    system: existingSource?.system || '',
    reference: existingSource?.reference || '',
    url: existingSource?.url || '',
    observedVersion: existingSource?.observedVersion || '',
    reason: '',
    ...(adoptedHomeIntent ? { homeIntent: adoptedHomeIntent } : {}),
  });
  if (initial && restoredDraft)
    form.modal.body.prepend(
      el('p', { className: 'notice' }, '已优先恢复原来的需求草稿；首页这次输入没有覆盖它。'),
    );
  else if (initial) form.save();
  const title = textInput();
  form.bind('title', title);
  const outcome = textArea('', 16384, 7);
  form.bind('outcome', outcome);
  const criteria = criteriaEditor(form, key);
  const contextPanel = el('section', {
    className: 'panel stack',
    'aria-label': '团队与项目约定',
    hidden: true,
  });
  const selectedContext = (): RequirementContextSnapshot | undefined => {
    const value = form.draft.projectContextSnapshot as RequirementContextSnapshot | undefined;
    return value &&
      value.teamId === session.identity.workspace.id &&
      value.projectId === String(form.draft.projectId || '') &&
      typeof value.text === 'string' &&
      value.text.trim() &&
      Number.isSafeInteger(value.teamRevision) &&
      value.teamRevision > 0 &&
      (value.projectId
        ? Number.isSafeInteger(value.projectRevision) && (value.projectRevision ?? 0) > 0
        : value.projectRevision === null)
      ? value
      : undefined;
  };
  // The selected project is assigned through the catalog after creation is confirmed.
  if (!requirement) {
    const [catalog, settings] = await Promise.all([
      api<{ projects: ProjectTarget[] }>('/api/product/catalog', { signal: ctx.signal }),
      api<{ workspace: TeamContext }>('/api/team/workspace', { signal: ctx.signal }).catch(
        () => null,
      ),
    ]);
    assertSession(ctx, session);
    if (settings && settings.workspace.id !== session.identity.workspace.id)
      throw new Error('读取的团队约定与当前团队不同，请重新打开需求草稿后核对。');
    projects = catalog.projects.filter((item) => item.status === 'active');
    const select = el(
      'select',
      { className: 'input', 'aria-label': '所属项目' },
      el('option', { value: '' }, '暂不归入项目'),
      projects.map((item) => el('option', { value: item.id }, item.name)),
    );
    const originalProject = String(form.draft.projectId ?? project?.id ?? '');
    if (originalProject && !projects.some((item) => item.id === originalProject)) {
      const original = catalog.projects.find((item) => item.id === originalProject);
      select.append(
        el(
          'option',
          { value: originalProject },
          (original?.name || '原所属项目') + '（当前不可用）',
        ),
      );
    }
    select.value = originalProject;
    form.draft.projectId = originalProject;
    const projectIssue = el('p', { className: 'notice warning', role: 'status', hidden: true });
    const updateProject = () => {
      projectUnavailable = !!select.value && !projects.some((item) => item.id === select.value);
      projectIssue.hidden = !projectUnavailable;
      projectIssue.textContent = projectUnavailable
        ? '原项目当前不可用，已保留原归属。请选择其他项目，或明确选择暂不归入项目后创建。'
        : '';
    };
    const currentProject = () => projects.find((item) => item.id === select.value);
    const availableContext = (): RequirementContextSnapshot | undefined => {
      if (!settings || projectUnavailable) return;
      const selected = currentProject();
      const text = formatProjectContext(selected, settings.workspace, { includeAcceptance: false });
      if (!text.trim()) return;
      return {
        teamId: settings.workspace.id,
        teamName: settings.workspace.name,
        teamRevision: settings.workspace.revision || 1,
        projectId: selected?.id || '',
        projectName: selected?.name || '',
        projectRevision: selected?.revision ?? null,
        text,
      };
    };
    const useContext = el('input', { type: 'checkbox' });
    const contextNotice = el('p', { className: 'muted', role: 'status' });
    const contextPreview = el('div', { className: 'stack' });
    const criteriaNotice = el('p', { className: 'muted', role: 'status' });
    const importCriteria = button(
      '带入项目验收标准',
      () => {
        try {
          const count = criteria.append(currentProject()?.acceptanceCriteria || []);
          criteriaNotice.textContent = count
            ? '已追加 ' + count + ' 条项目要求，原有验收标准保持不变，可以继续编辑或删除。'
            : '这些项目要求已在当前清单中，没有重复添加。';
          form.error.replaceChildren();
        } catch (error) {
          form.error.textContent = message(error);
        }
      },
      'button secondary',
    );
    const updateContext = () => {
      const retained = selectedContext();
      const available = availableContext();
      const selected = Boolean(form.draft.useProjectContext);
      const preview = selected ? retained : available;
      useContext.checked = selected;
      useContext.disabled = !available && !retained && !selected;
      importCriteria.disabled = !currentProject()?.acceptanceCriteria?.length;
      contextPanel.hidden =
        !available &&
        !retained &&
        !selected &&
        !currentProject()?.acceptanceCriteria?.length &&
        Boolean(settings);
      contextNotice.textContent =
        selected && !retained
          ? '原选用约定无法与当前团队或项目对应。请取消选用，或重新勾选当前约定后创建。'
          : !settings
            ? '团队约定暂未读取。已选快照仍保留；可先保存草稿并重新打开后核对。'
            : selected
              ? '创建时会把下面的固定版本加入预期结果，手写内容会一并保留。'
              : available
                ? '勾选后把下面的团队与项目约定加入预期结果；验收清单可以单独编辑。'
                : '当前团队和项目没有可带入的背景或工作约定。';
      contextPreview.replaceChildren(
        preview
          ? el(
              'details',
              { open: true },
              el(
                'summary',
                {},
                (selected ? '将使用的约定' : '可选约定') +
                  ' · 团队第 ' +
                  preview.teamRevision +
                  ' 版' +
                  (preview.projectId
                    ? ' · ' + preview.projectName + ' 第 ' + preview.projectRevision + ' 版'
                    : ''),
              ),
              prose(preview.text),
            )
          : document.createDocumentFragment(),
      );
      if (
        selected &&
        retained &&
        available &&
        (retained.text !== available.text ||
          retained.teamRevision !== available.teamRevision ||
          retained.projectRevision !== available.projectRevision)
      )
        contextNotice.append(
          el(
            'span',
            {},
            ' 当前设置已有更新，原草稿快照未改变；取消后重新勾选可改用本次读取的约定。',
          ),
        );
    };
    useContext.addEventListener('change', () => {
      if (useContext.checked) {
        const snapshot = availableContext() || selectedContext();
        if (!snapshot) {
          useContext.checked = false;
          form.error.textContent = '当前没有可核对的约定，请重新打开后读取。';
        } else form.draft.projectContextSnapshot = snapshot;
      }
      form.draft.useProjectContext = useContext.checked;
      form.save();
      updateContext();
    });
    select.addEventListener('change', () => {
      form.draft.projectId = select.value;
      form.draft.useProjectContext = false;
      updateProject();
      criteriaNotice.textContent = '已保留现有验收标准。可按需追加当前项目的默认要求。';
      form.save();
      updateContext();
    });
    updateProject();
    if (!restoredDraft) {
      const snapshot = availableContext();
      if (snapshot) {
        form.draft.projectContextSnapshot = snapshot;
        form.draft.useProjectContext = true;
      }
      const count = criteria.append(currentProject()?.acceptanceCriteria || []);
      if (count)
        criteriaNotice.textContent =
          '已按项目默认要求填写 ' + count + ' 条验收标准，可以继续编辑或删除。';
      form.save();
    }
    contextPanel.append(
      el('h3', {}, '团队与项目约定'),
      el('label', {}, useContext, ' 使用团队与项目约定'),
      contextNotice,
      contextPreview,
      importCriteria,
      criteriaNotice,
    );
    updateContext();
    form.modal.body.append(
      field(
        '所属项目',
        select,
        projects.length
          ? '需求会归入所选项目，团队资料按适用项目展示。团队成员仍可查看团队需求。'
          : '这个团队当前没有可用项目。可以先创建未归属需求，稍后在项目页归入。',
      ),
      projectIssue,
    );
  }
  form.modal.body.append(
    field('需求标题', title),
    field('预期结果', outcome, '描述谁需要什么、为什么需要，以及交付后的变化。'),
    contextPanel,
    field(
      '验收标准',
      criteria.element,
      '每条描述一个可确认的结果。编辑或调整顺序会保留该条身份；新增、拆分的标准分别记录。',
    ),
  );
  const source = el('details', {}, el('summary', {}, '关联业务来源（可选）'));
  for (const [keyName, label, max] of [
    ['system', '来源系统', 256],
    ['reference', '事项名称或编号', 2048],
    ['url', '来源链接', 4096],
    ['observedVersion', '来源版本', 512],
  ] as [string, string, number][]) {
    const input = textInput('', max);
    form.bind(keyName, input);
    source.append(field(label, input));
  }
  form.modal.body.append(source);
  if (requirement) {
    const reason = textArea('', 4096, 3);
    form.bind('reason', reason);
    form.modal.body.append(field('变更说明', reason, '说明本次调整如何影响交付与验收。'));
  }
  let basisConfirmed = !requirement || form.draft.basis === requirement.contentRevision;
  if (!basisConfirmed) {
    const checkbox = el('input', { type: 'checkbox' });
    form.modal.body.prepend(
      el(
        'section',
        { className: 'panel status' },
        el('h3', {}, '需求已经更新'),
        el('p', {}, '你的草稿保留在旧版本上。请对照当前需求后，确认要把这些编辑应用到最新内容。'),
        el(
          'details',
          {},
          el('summary', {}, '查看当前需求'),
          el('h4', {}, requirement!.title),
          prose(requirement!.outcome),
          el(
            'ul',
            {},
            acceptanceItems(requirement!).map((item) => el('li', {}, item.text)),
          ),
        ),
        el('label', {}, checkbox, ' 我已对照当前内容，继续编辑草稿'),
      ),
    );
    checkbox.addEventListener('change', () => {
      basisConfirmed = checkbox.checked;
      if (basisConfirmed) {
        form.draft.basis = requirement!.contentRevision;
        form.save();
      }
    });
  }
  form.submit(
    requirement ? '保存需求变更' : '创建需求',
    async () => {
      if (!basisConfirmed) throw new Error('请先对照并确认最新需求内容。');
      const content: Record<string, unknown> = {
        title: requireText(form.draft.title, '需求标题'),
        outcome: requireText(form.draft.outcome, '预期结果'),
        acceptance: (form.draft.criteria as AcceptanceItem[])
          .map((item) => ({ id: item.id, text: item.text.trim() }))
          .filter((item) => item.text),
      };
      if (!requirement && form.draft.useProjectContext) {
        const snapshot = selectedContext();
        if (!snapshot) throw new Error('请重新核对本次选用的团队与项目约定。');
        content.outcome += '\n\n' + snapshot.text;
      }
      if (String(content.outcome).length > 16384)
        throw new Error('预期结果与选用约定合计超过 16384 字，请精简内容或取消选用约定。');
      if (
        (content.acceptance as AcceptanceItem[]).length > 128 ||
        (content.acceptance as AcceptanceItem[]).some((item) => item.text.length > 2048)
      )
        throw new Error('验收标准最多 128 条，每条不超过 2048 字。');
      if (requirement?.externalRef) content.externalRef = requirement.externalRef;
      // Content edits do not change catalog membership, including drafts from older forms.
      const chosenProject = requirement ? '' : String(form.draft.projectId || '').trim();
      if (chosenProject && !projects.some((item) => item.id === chosenProject))
        throw new Error('所选项目不在当前团队，请重新选择。');
      if (
        ['system', 'reference', 'url', 'observedVersion'].some((name) =>
          String(form.draft[name]).trim(),
        )
      ) {
        const businessSource: Record<string, string> = {
          system: requireText(form.draft.system, '来源系统'),
          reference: requireText(form.draft.reference, '来源事项'),
        };
        if (String(form.draft.url).trim()) {
          const url = safeExternal(String(form.draft.url).trim());
          if (!url) throw new Error('来源链接需要是有效的 HTTP(S) 地址。');
          businessSource.url = url;
        }
        if (String(form.draft.observedVersion).trim())
          businessSource.observedVersion = String(form.draft.observedVersion).trim();
        content.businessSource = businessSource;
      }
      const id = requirement?.id || String(form.draft.id);
      await mutate(
        ctx,
        session,
        id,
        requirement ? 'revised' : 'created',
        requirement ? 'edit-form' : 'create-form',
        key,
        form.draft,
        requirement ? requirementPath(id) + '/revisions' : '/api/team/requirements',
        requirement
          ? {
              expectedRevision: requirement.revision,
              content,
              reason: requireText(form.draft.reason, '变更说明'),
            }
          : { requirement: { id, ...content } },
        // A project chosen in this form must reach the assignment step, otherwise
        // the requirement lands outside every project list.
        chosenProject ? projects.find((item) => item.id === chosenProject) : undefined,
        !requirement && isHomeIntent(form.draft.homeIntent) ? form.draft.homeIntent : undefined,
      );
      if (!ctx.signal.aborted)
        ctx.navigate(
          requirementHref(id) +
            (chosenProject ? '?project=' + encodeURIComponent(chosenProject) : ''),
        );
    },
    () => !projectUnavailable,
  );
}
function candidateEditor(ctx: ViewContext, session: Session, requirement: Requirement): void {
  const key = 'team:' + session.identity.member.id + ':' + requirement.id + ':candidate';
  const legacyKey = key + ':' + requirement.contentRevision;
  const legacy = readDraft<FormDraft>(legacyKey);
  if (!readDraft(key) && legacy) saveDraft(key, { ...legacy, basis: requirement.contentRevision });
  const form = draftDialog(ctx, session, '提交交付成果', key, {
    id: requestId(),
    basis: requirement.contentRevision,
    summary: '',
    url: '',
    sourceRevision: '',
    artifactRevision: '',
  });
  form.modal.body.append(
    badge('对应需求 v' + requirement.contentRevision, 'blue'),
    el('p', {}, requirement.title),
  );
  let basisConfirmed = form.draft.basis === requirement.contentRevision;
  if (!basisConfirmed) {
    const confirm = el('input', { type: 'checkbox' });
    form.modal.body.append(
      el(
        'section',
        { className: 'panel status' },
        el('h3', {}, '交付约定已经变化'),
        el('p', {}, '原成果草稿和附件已保留。请对照当前约定，再确认是否继续提交。'),
        el(
          'details',
          {},
          el('summary', {}, '查看当前交付约定'),
          prose(requirement.outcome),
          el(
            'ol',
            {},
            acceptanceItems(requirement).map((item) => el('li', {}, item.text)),
          ),
        ),
        el('label', {}, confirm, ' 我已对照当前约定，继续准备此成果'),
      ),
    );
    confirm.addEventListener('change', () => {
      basisConfirmed = confirm.checked;
      if (basisConfirmed) {
        form.draft.basis = requirement.contentRevision;
        form.save();
      }
    });
  }
  const summary = textArea('', 4096);
  form.bind('summary', summary);
  const urlInput = textInput('', 4096);
  form.bind('url', urlInput);
  const source = textInput('', 512);
  form.bind('sourceRevision', source);
  const version = textInput('', 512);
  form.bind('artifactRevision', version);
  const file = el('input', { type: 'file', className: 'input' });
  const uploaded = el('div', { className: 'stack' });
  const uploadState = el('p', { className: 'muted', role: 'status' });
  let uploading = false;
  const drawUploaded = () => {
    const artifact = form.draft.uploadedArtifact as SharedArtifact | undefined;
    uploaded.replaceChildren();
    if (artifact && artifactValid(artifact))
      uploaded.append(
        badge('已存入团队', 'green'),
        el('strong', {}, artifact.name),
        el('span', { className: 'muted' }, byteSize(artifact.size) + ' · 可独立阅读与下载'),
        link('查看附件', artifact.href, 'button secondary'),
      );
  };
  const upload = button(
    '上传到团队',
    async () => {
      assertSession(ctx, session);
      if (readDraft(artifactUploadKey(session))) {
        uploadState.textContent = '请先核对上一份附件的上传结果。';
        return;
      }
      const chosen = file.files?.[0];
      if (!chosen) {
        uploadState.textContent = '请先选择文件。';
        return;
      }
      if (chosen.size > artifactLimit) {
        uploadState.textContent = '单个附件最多 8 MiB。较大的制品请使用团队制品库链接。';
        return;
      }
      if (
        !chosen.name.trim() ||
        chosen.name.length > 240 ||
        /[\u0000-\u001f\u007f/\\]/.test(chosen.name)
      ) {
        uploadState.textContent = '请使用不含路径或控制字符、长度不超过 240 字的文件名。';
        return;
      }
      uploading = true;
      upload.disabled = true;
      save.disabled = true;
      uploadState.textContent = '正在上传文件并核对保存版本…';
      form.save();
      try {
        const bytes = await chosen.arrayBuffer();
        const pending: ArtifactPending = {
          requestId: requestId(),
          actorId: session.identity.member.id,
          name: chosen.name.trim(),
          mediaType: chosen.type.split(';')[0]?.trim().toLowerCase() || 'application/octet-stream',
          size: bytes.byteLength,
          sha256: await byteDigest(bytes),
          draftKey: key,
          requirementId: requirement.id,
        };
        assertSession(ctx, session);
        saveDraft(artifactUploadKey(session), pending);
        if (readDraft<ArtifactPending>(artifactUploadKey(session))?.requestId !== pending.requestId)
          throw new Error('无法保留上传状态，本次尚未发送。请启用浏览器存储后重试。');
        const artifact = await sendArtifact(session, pending, bytes);
        Object.assign(form.draft, readDraft<FormDraft>(key) || {});
        urlInput.value = String(form.draft.url);
        source.value = String(form.draft.sourceRevision);
        version.value = String(form.draft.artifactRevision);
        summary.value = String(form.draft.summary);
        form.draft.uploadedArtifact = artifact;
        form.save();
        if (!ctx.signal.aborted) {
          drawUploaded();
          uploadState.textContent = '附件已完整保存到团队。提交成果后，团队可以围绕此版本审阅。';
        }
      } catch (error) {
        uploadState.textContent = message(error);
        const pending = artifactPendingNotice(ctx, session);
        if (pending) uploaded.append(pending);
      } finally {
        uploading = false;
        upload.disabled = !!readDraft(artifactUploadKey(session));
        save.disabled =
          pendingBlocked(session.identity.member) || !!readDraft(artifactUploadKey(session));
      }
    },
    'button secondary',
  );
  upload.disabled = !!readDraft(artifactUploadKey(session));
  form.modal.body.append(
    field('交付说明', summary, '说明完成内容、验证结果及已知限制。'),
    el(
      'section',
      { className: 'panel stack' },
      el('h3', {}, '保存一份团队附件'),
      field(
        '选择文件',
        file,
        '支持文档、文本、压缩包等，单文件最多 8 MiB。上传后审阅者读取团队保存的副本。',
      ),
      upload,
      uploadState,
      uploaded,
    ),
    field(
      '成果链接',
      urlInput,
      '上传后会自动填入团队附件链接；也可填写团队代码审阅、文档或制品库链接。',
    ),
    el(
      'details',
      { className: 'panel' },
      el('summary', {}, '成果版本'),
      field(
        '代码或来源版本',
        source,
        '附件会自动记录文件版本。外部成果请填写 commit、文档版本等。',
      ),
      field('成果版本', version, '附件自动使用内容校验值；外部成果填写确切制品或构建版本。'),
    ),
  );
  drawUploaded();
  const previousUpload = artifactPendingNotice(ctx, session);
  if (previousUpload) form.modal.body.append(previousUpload);
  const save = form.submit('提交成果供审阅', async () => {
    if (!basisConfirmed) throw new Error('请先对照当前交付约定并确认成果草稿。');
    if (uploading || readDraft(artifactUploadKey(session)))
      throw new Error('请先确认附件上传结果，再提交成果。');
    const url = safeExternal(String(form.draft.url).trim());
    if (!url) throw new Error('请填写有效的 HTTP(S) 成果链接。');
    const artifactId = artifactIdFromUrl(url);
    if (artifactId) {
      const observed = await api<{ artifact: SharedArtifact }>(
        '/api/product/artifacts/' + artifactId,
        { signal: ctx.signal },
      );
      if (!artifactValid(observed.artifact) || observed.artifact.id !== artifactId)
        throw new Error('附件尚未确认保存在团队，请先核对上传结果。');
    } else if (isLoopback(url))
      throw new Error(
        '团队成员无法访问你的本机地址。请上传文件到团队，或使用团队共享系统中的链接。',
      );
    await mutate(
      ctx,
      session,
      requirement.id,
      'candidate',
      'candidate-form',
      key,
      form.draft,
      requirementPath(requirement.id) + '/candidates',
      {
        expectedRevision: requirement.revision,
        candidate: {
          id: form.draft.id,
          requirementRevision: requirement.contentRevision,
          sourceRevision: requireText(form.draft.sourceRevision, '来源版本'),
          artifactRevision: requireText(form.draft.artifactRevision, '成果版本'),
          url,
          summary: requireText(form.draft.summary, '交付说明'),
        },
      },
    );
    clearDraft(legacyKey);
  });
  if (readDraft(artifactUploadKey(session))) save.disabled = true;
}
function feedbackEditor(
  ctx: ViewContext,
  session: Session,
  requirement: Requirement,
  candidate?: Candidate,
): void {
  const key =
    'team:' +
    session.identity.member.id +
    ':' +
    requirement.id +
    ':feedback:' +
    requirement.contentRevision +
    ':' +
    (candidate?.digest || 'scope');
  const form = draftDialog(ctx, session, candidate ? '对成果提出反馈' : '需求讨论', key, {
    text: '',
  });
  form.modal.body.append(
    badge(
      candidate
        ? '针对成果：' + excerpt(candidate.summary, 72)
        : '针对需求 v' + requirement.contentRevision,
      'blue',
    ),
  );
  const input = textArea('', 8192, 7);
  form.bind('text', input);
  form.modal.body.append(field('反馈内容', input, '描述具体问题、预期结果和必要的上下文。'));
  form.submit('发表反馈', async () => {
    await mutate(
      ctx,
      session,
      requirement.id,
      'feedback',
      'feedback-form',
      key,
      form.draft,
      requirementPath(requirement.id) + '/feedback',
      {
        expectedRevision: requirement.revision,
        feedback: {
          requirementRevision: requirement.contentRevision,
          ...(candidate ? { candidate: { id: candidate.id, digest: candidate.digest } } : {}),
          text: requireText(form.draft.text, '反馈内容'),
        },
      },
    );
  });
}
function decisionEditor(
  ctx: ViewContext,
  session: Session,
  requirement: Requirement,
  candidate: Candidate,
  criterion?: AcceptanceItem,
): void {
  const key =
    'team:' +
    session.identity.member.id +
    ':' +
    requirement.id +
    ':decision:' +
    candidate.digest +
    ':' +
    (criterion?.id || 'overall') +
    ':r' +
    candidate.requirementRevision;
  const form = draftDialog(ctx, session, criterion ? '验收此项' : '记录整体审阅', key, {
    verdict: 'inconclusive',
    reason: '',
  });
  form.modal.body.append(
    el(
      'section',
      { className: 'panel' },
      badge('需求 v' + candidate.requirementRevision, 'blue'),
      prose(candidate.summary),
      el(
        'p',
        { className: 'meta' },
        '来源版本：' + candidate.sourceRevision + ' · 成果版本：' + candidate.artifactRevision,
      ),
      candidateReference(candidate, requirement.id),
    ),
  );
  if (criterion)
    form.modal.body.append(
      el('section', { className: 'panel' }, el('h3', {}, '本次验收标准'), prose(criterion.text)),
    );
  const verdict = selected(
    [
      ['accepted', criterion ? '此项已符合标准' : '整体审阅通过'],
      ['needs-work', '需要修改'],
      ['inconclusive', '暂时无法确认'],
    ],
    'inconclusive',
  );
  form.bind('verdict', verdict);
  const reason = textArea('', 4096, 6);
  form.bind('reason', reason);
  form.modal.body.append(
    field('审阅结论', verdict),
    field('审阅说明', reason, '说明依据、需要修改的具体内容，或仍待确认的问题。'),
  );
  form.submit('提交审阅结论', async () => {
    await mutate(
      ctx,
      session,
      requirement.id,
      'decision',
      'decision-form',
      key,
      form.draft,
      requirementPath(requirement.id) + '/decisions',
      {
        expectedRevision: requirement.revision,
        decision: {
          kind: criterion ? 'acceptance' : 'candidate',
          ...(criterion ? { acceptanceId: criterion.id } : {}),
          requirementRevision: candidate.requirementRevision,
          candidate: { id: candidate.id, digest: candidate.digest },
          verdict: form.draft.verdict,
          reason: requireText(form.draft.reason, '审阅说明'),
        },
      },
    );
  });
}
function acceptanceReview(
  ctx: ViewContext,
  session: Session,
  requirement: Requirement,
  event: TeamEvent,
  current: boolean,
): HTMLElement {
  const section = el('section', { className: 'acceptance-review' });
  const candidate = event.data as Candidate;
  const review = event.review;
  section.append(
    el(
      'h3',
      {},
      current ? (review?.items.length === 0 ? '整体审阅' : '逐项验收') : '此版本的验收记录',
    ),
  );
  if (!review) {
    section.append(
      el('p', { className: 'notice' }, '验收记录暂时无法读取，请刷新核对。'),
      button('重新读取验收记录', ctx.refresh),
    );
    return section;
  }
  if (!review.items.length) {
    const overallLabels: Record<CandidateReview['state'], string> = {
      pending: '等待整体审阅',
      accepted: '整体审阅已通过',
      'needs-work': '整体审阅需要修改',
      inconclusive: '整体审阅待进一步确认',
    };
    section.append(
      el(
        'div',
        { className: 'actions' },
        badge(
          overallLabels[review.state],
          review.state === 'accepted' ? 'green' : review.state === 'pending' ? 'neutral' : 'amber',
        ),
        !current ? badge('历史版本，不影响当前验收') : null,
      ),
      el('p', { className: 'muted' }, '这份需求没有逐项验收标准，整体审阅针对这份成果记录。'),
    );
    if (current && review.appliesToCurrentRequirement) {
      if (canReview(session.identity.member))
        section.append(
          button(
            review.state === 'pending' ? '审阅整体成果' : '更新整体审阅',
            () => decisionEditor(ctx, session, requirement, candidate),
            'button primary',
          ),
        );
      else section.append(el('p', { className: 'muted' }, '整体审阅由团队审阅者或管理员完成。'));
      if (canWrite(session.identity.member))
        section.append(button('补充验收标准', () => requirementEditor(ctx, session, requirement)));
    }
    return section;
  }
  section.append(
    el(
      'div',
      { className: 'actions' },
      badge(
        review.acceptedCount + ' / ' + review.totalCount + ' 项已确认',
        review.state === 'accepted' ? 'green' : 'neutral',
      ),
      review.state === 'needs-work' ? badge('仍有待修改项', 'amber') : null,
      !current ? badge('历史版本，不影响当前验收') : null,
    ),
  );
  const list = el('div', { className: 'acceptance-review-list' });
  review.items.forEach((item, index) => {
    const decision = item.decision;
    const verdict = decision?.verdict;
    const label =
      verdict === 'accepted'
        ? '已确认'
        : verdict === 'needs-work'
          ? '需要修改'
          : verdict === 'inconclusive'
            ? '待进一步确认'
            : '待验收';
    const description = el(
      'div',
      {},
      el(
        'div',
        { className: 'actions' },
        el('strong', {}, index + 1 + '. ' + item.text),
        badge(
          label,
          verdict === 'accepted' ? 'green' : verdict === 'needs-work' ? 'amber' : 'neutral',
        ),
      ),
    );
    const technical = candidate.evidence?.items.find((entry) => entry.acceptanceId === item.id);
    const verification = candidate.evidence?.verification;
    const applicable = verification?.applicability === 'current';
    const technicalLabel = !verification
      ? '未提供检查记录'
      : !applicable
        ? '检查适用性待确认'
        : technical?.disposition === 'satisfied'
          ? '支持此项'
          : technical?.disposition === 'unsatisfied'
            ? '尚未支持此项'
            : '待确认';
    description.append(el('p', { className: 'muted' }, '提交时验证：' + technicalLabel));
    if (technical && verification)
      description.append(
        el(
          'details',
          {},
          el('summary', {}, '查看技术检查依据'),
          prose(technical.reason),
          verification.finishedAt
            ? el('p', { className: 'muted' }, '检查完成于 ' + formatDate(verification.finishedAt))
            : null,
          el('p', { className: 'meta' }, '检查范围：' + verification.claim),
          el('p', { className: 'meta' }, '收据摘要：' + verification.receiptDigest),
        ),
      );
    if (decision) {
      const basis = el(
        'div',
        {},
        prose(decision.reason),
        el(
          'p',
          { className: 'muted' },
          decision.actor.name + ' · ' + formatDate(decision.createdAt),
        ),
      );
      description.append(
        verdict === 'needs-work'
          ? basis
          : el('details', {}, el('summary', {}, '查看审阅依据'), basis),
      );
    }
    const controls = el('div', { className: 'actions' });
    if (current && review.appliesToCurrentRequirement && canReview(session.identity.member)) {
      const act = button(
        decision ? '更新结论' : '验收此项',
        () => decisionEditor(ctx, session, requirement, candidate, item),
        'button secondary',
      );
      act.setAttribute('aria-label', (decision ? '更新第 ' : '验收第 ') + (index + 1) + ' 项');
      controls.append(act);
    }
    list.append(el('div', { className: 'acceptance-review-item' }, description, controls));
  });
  section.append(list);
  return section;
}

function questionEditor(ctx: ViewContext, session: Session, requirement: Requirement): void {
  const key =
    'team:' +
    session.identity.member.id +
    ':' +
    requirement.id +
    ':question:' +
    requirement.contentRevision;
  const form = draftDialog(ctx, session, '记录需求决策', key, {
    questionId: requestId(),
    question: '',
    answer: '',
    reason: '',
  });
  form.modal.body.append(badge('需求 v' + requirement.contentRevision, 'blue'));
  for (const [name, label, max] of [
    ['question', '需要明确的问题', 2048],
    ['answer', '已确认的决定', 4096],
    ['reason', '决策依据', 4096],
  ] as [string, string, number][]) {
    const input = textArea('', max, 3);
    form.bind(name, input);
    form.modal.body.append(field(label, input));
  }
  form.submit('保存需求决策', async () => {
    await mutate(
      ctx,
      session,
      requirement.id,
      'decision',
      'decision-form',
      key,
      form.draft,
      requirementPath(requirement.id) + '/decisions',
      {
        expectedRevision: requirement.revision,
        decision: {
          kind: 'requirement',
          requirementRevision: requirement.contentRevision,
          questionId: form.draft.questionId,
          question: requireText(form.draft.question, '问题'),
          answer: requireText(form.draft.answer, '决定'),
          reason: requireText(form.draft.reason, '决策依据'),
        },
      },
    );
  });
}
async function responsibilityEditor(
  ctx: ViewContext,
  session: Session,
  requirement: Requirement,
  state: Responsibility,
  action: 'claim' | 'offer' | 'accept' | 'cancel' | 'release',
): Promise<void> {
  const labels = {
    claim: '由我负责',
    offer: '交接负责人',
    accept: '接受交接',
    cancel: '取消交接',
    release: '释放负责人',
  };
  const key =
    'team:' +
    session.identity.member.id +
    ':' +
    requirement.id +
    ':responsibility:' +
    requirement.revision +
    ':' +
    action;
  const form = draftDialog(ctx, session, labels[action], key, { reason: '', toMemberId: '' });
  if (action === 'offer') {
    try {
      const result = await api<{ members: Member[] }>('/api/team/members', { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      const members = result.members.filter(
        (member) => member.status === 'active' && canWrite(member) && member.id !== state.owner?.id,
      );
      const recipient = selected(
        [
          ['', '选择接手成员'],
          ...members.map((member) => [member.id, member.name] as [string, string]),
        ],
        '',
      );
      form.bind('toMemberId', recipient);
      form.modal.body.append(field('接手成员', recipient, '对方接受之前，当前负责人继续负责。'));
      if (!members.length)
        form.modal.body.append(
          el('p', { className: 'muted' }, '暂时没有其他可接手的贡献者或管理员。'),
        );
    } catch (error) {
      form.error.textContent = message(error);
      form.modal.body.append(form.error);
      return;
    }
  }
  if (state.pendingHandoff && ['accept', 'cancel'].includes(action))
    form.modal.body.append(
      el('p', {}, state.pendingHandoff.from.name + ' → ' + state.pendingHandoff.to.name),
      prose(state.pendingHandoff.reason),
    );
  if (action === 'release')
    form.modal.body.append(el('p', {}, '释放后此需求将等待团队成员接手，已有成果和讨论会保留。'));
  const reason = textArea('', 4096, 4);
  form.bind('reason', reason);
  form.modal.body.append(field(action === 'offer' ? '交接说明' : '说明', reason));
  form.submit(labels[action], async () => {
    const responsibility: Record<string, unknown> = {
      action,
      reason: requireText(form.draft.reason, '说明'),
    };
    if (action === 'offer')
      responsibility.toMemberId = requireText(form.draft.toMemberId, '接手成员');
    if (action === 'accept' || action === 'cancel') {
      if (!state.pendingHandoff) throw new Error('交接状态已经变化，请刷新后重试。');
      responsibility.offer = { id: state.pendingHandoff.id, digest: state.pendingHandoff.digest };
    }
    await mutate(
      ctx,
      session,
      requirement.id,
      'responsibility',
      'responsibility-form',
      key,
      form.draft,
      requirementPath(requirement.id) + '/responsibility',
      { expectedRevision: requirement.revision, responsibility },
    );
  });
}
async function handlingEditor(
  ctx: ViewContext,
  session: Session,
  requirement: Requirement,
  event: TeamEvent,
  candidates: Candidate[],
  existing?: Handling,
): Promise<void> {
  const observation = await api<{
    requirementId: string;
    revision: number;
    contentRevision: number;
    event: TeamEvent;
    digest: string;
  }>(requirementPath(requirement.id) + '/events/' + encodeURIComponent(event.id), {
    signal: ctx.signal,
  });
  assertSession(ctx, session);
  if (
    observation.requirementId !== requirement.id ||
    observation.contentRevision !== requirement.contentRevision ||
    observation.revision !== requirement.revision ||
    observation.event.id !== event.id ||
    !observation.event.appliesToCurrentRequirement ||
    observation.event.supersededBy
  ) {
    notify('需求或反馈已经变化，请先刷新查看最新内容。', 'info');
    ctx.refresh();
    return;
  }
  const key =
    'team:' + session.identity.member.id + ':' + requirement.id + ':handling:' + observation.digest;
  const form = draftDialog(ctx, session, '处理反馈', key, {
    state: existing?.state || 'received',
    summary: '',
    candidateId: existing?.candidate?.id || '',
  });
  form.modal.body.append(
    el(
      'section',
      { className: 'panel' },
      prose(String(event.data.text || event.data.reason || '')),
    ),
  );
  const state = selected<Handling['state']>(
    [
      ['received', '已收到'],
      ['working', '处理中'],
      ['addressed', '已提供修复成果'],
      ['declined', '不采纳'],
    ],
    'received',
  );
  form.bind('state', state);
  const candidate = selected(
    [
      ['', '选择对应成果'],
      ...candidates.map((item) => [item.id, excerpt(item.summary, 90)] as [string, string]),
    ],
    '',
  );
  form.bind('candidateId', candidate);
  const summary = textArea('', 4096, 5);
  form.bind('summary', summary);
  form.modal.body.append(
    field('处理状态', state),
    field('修复成果', candidate, '标记已提供修复成果时，需要关联确切成果，供提出者继续审阅。'),
    field('处理说明', summary),
  );
  form.submit('保存处理结果', async () => {
    const chosen = candidates.find((item) => item.id === form.draft.candidateId);
    if (form.draft.state === 'addressed' && !chosen)
      throw new Error('请先提交并选择本次反馈对应的修复成果。');
    await mutate(
      ctx,
      session,
      requirement.id,
      'feedback-handling',
      'handling-form',
      key,
      form.draft,
      requirementPath(requirement.id) + '/feedback-handling',
      {
        expectedRevision: requirement.revision,
        handling: {
          feedback: { id: event.id, digest: observation.digest },
          state: form.draft.state,
          summary: requireText(form.draft.summary, '处理说明'),
          ...(chosen ? { candidate: { id: chosen.id, digest: chosen.digest } } : {}),
        },
      },
    );
  });
}

interface MemberPending {
  marker: string;
  kind: 'add' | 'edit' | 'rotate' | 'revoke';
  id: string;
  name: string;
  role: Role;
  expectedCredentialVersion?: number;
  expectedUpdatedAt?: string;
}
const memberPendingKey = (session: Session) =>
  'team-member-change:' + session.identity.workspace.id + ':' + session.identity.member.id;
function memberPending(session: Session): MemberPending | null {
  const value = readDraft<MemberPending>(memberPendingKey(session));
  if (!value) return null;
  if (
    !uuid.test(value.marker) ||
    (!uuid.test(value.id) && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(value.id)) ||
    !['add', 'edit', 'rotate', 'revoke'].includes(value.kind) ||
    !Object.hasOwn(roles, value.role) ||
    typeof value.name !== 'string' ||
    !value.name.trim() ||
    (value.kind !== 'add' &&
      (!Number.isSafeInteger(value.expectedCredentialVersion) ||
        (value.expectedCredentialVersion ?? 0) <= 0)) ||
    (value.kind === 'edit' &&
      (typeof value.expectedUpdatedAt !== 'string' ||
        !Number.isFinite(Date.parse(value.expectedUpdatedAt))))
  )
    throw new Error('成员管理提交记录无法读取，请保留当前记录并联系维护者核对。');
  return value;
}
const memberStorageUnavailable =
  '无法保留成员操作状态，请恢复浏览器存储后再试；尚未发送的操作不会提交。';
const sameMemberPending = (left: MemberPending | null, right: MemberPending | null) =>
  JSON.stringify(left) === JSON.stringify(right);
async function replaceMemberPending(
  ctx: ViewContext,
  session: Session,
  expected: MemberPending | null,
  next: MemberPending | null,
  completedCreation?: MemberPending,
): Promise<void> {
  await coordinateDraft(
    memberPendingKey(session),
    () => {
      assertSession(ctx, session);
      if (!sameMemberPending(memberPending(session), expected))
        throw new Error('另一页面已更新成员操作，请重新读取成员目录后核对。');
      if (completedCreation?.kind === 'add') {
        const editorKey =
          'team-member-editor:' +
          session.identity.workspace.id +
          ':' +
          session.identity.member.id +
          ':new';
        const editor = readDraft<{ id: string; name: string; role: Role }>(editorKey);
        if (
          editor?.id === completedCreation.id &&
          typeof editor.name === 'string' &&
          editor.name.trim() === completedCreation.name &&
          editor.role === completedCreation.role
        ) {
          clearDraft(editorKey);
          if (JSON.stringify(readDraft(editorKey)) === JSON.stringify(editor))
            throw new Error('成员状态已核对，但本机编辑草稿尚未清除。请恢复浏览器存储后再核对。');
        }
      }
      if (next) saveDraft(memberPendingKey(session), next);
      else clearDraft(memberPendingKey(session));
      if (!sameMemberPending(memberPending(session), next))
        throw new Error('本机尚未保存这次成员操作状态，请保留本页并恢复浏览器存储。');
    },
    memberStorageUnavailable,
  );
}
async function clearMemberEditorDraft(
  ctx: ViewContext,
  session: Session,
  key: string,
  expected: { id: string; name: string; role: Role },
): Promise<void> {
  await coordinateDraft(
    key,
    () => {
      assertSession(ctx, session);
      if (JSON.stringify(readDraft(key)) !== JSON.stringify(expected)) return;
      clearDraft(key);
      if (JSON.stringify(readDraft(key)) === JSON.stringify(expected))
        throw new Error('成员操作已完成，但本机编辑草稿尚未清除。');
    },
    memberStorageUnavailable,
  );
}
function memberAccessPanel(session: Session, member: Actor): HTMLElement {
  const guide = memberAccessGuide(location.origin, {
    workspace: session.identity.workspace,
    member,
  });
  const entry = textInput(guide.entryUrl, 2048);
  entry.readOnly = true;
  const status = el('p', { className: 'muted', role: 'status' });
  const fallback = textArea(guide.copyText, 8192, 10);
  fallback.readOnly = true;
  const fallbackField = field('加入说明', fallback);
  fallbackField.hidden = true;
  const copy = button('复制加入说明', async () => {
    try {
      await navigator.clipboard.writeText(guide.copyText);
      status.textContent = '已复制加入说明，其中不含个人登录凭据。';
    } catch {
      fallbackField.hidden = false;
      fallback.focus();
      fallback.select();
      status.textContent = '浏览器未允许自动复制，请复制选中的加入说明。';
    }
  });
  return el(
    'section',
    { className: 'stack', 'aria-label': '成员加入方式' },
    el('p', {}, member.name + ' · ' + guide.roleLabel),
    field('团队入口', entry),
    el('p', { className: guide.localOnly ? 'notice warning' : 'muted' }, guide.reachability),
    el('p', {}, guide.permissions),
    el('p', { className: 'muted' }, guide.credentialLifetime),
    copy,
    status,
    fallbackField,
  );
}
function memberAccessDialog(ctx: ViewContext, session: Session, member: Member): void {
  assertSession(ctx, session);
  const dialog = scopedDialog(ctx, member.name + ' · 加入说明');
  dialog.body.append(
    memberAccessPanel(session, member),
    el(
      'p',
      { className: 'muted' },
      '这份说明不含个人登录凭据；原凭据只能由本人保管。需要新的凭据时，请由管理员明确重置。',
    ),
  );
  dialog.footer.append(button('关闭', dialog.close));
}
function credentialDialog(
  ctx: ViewContext,
  session: Session,
  member: Member,
  secret: string,
): void {
  if (!/^[a-f0-9]{64}$/i.test(secret))
    throw new Error('未收到完整的成员凭据，请核对成员后显式重置。');
  const dialog = scopedDialog(ctx, member.name + ' · 登录凭证');
  const value = el('input', {
    className: 'input',
    type: 'password',
    readOnly: true,
    value: secret,
    autocomplete: 'off',
    spellcheck: false,
  });
  const copyState = el('p', { className: 'muted', role: 'status' });
  dialog.body.append(
    el(
      'p',
      {},
      '成员已可使用此凭证登录 ' +
        session.identity.workspace.name +
        '。凭证只在这次响应中提供，关闭后可通过重置生成新的凭证。',
    ),
    memberAccessPanel(session, member),
    field('个人登录凭证', value),
    el('p', { className: 'muted' }, '复制加入说明后，请把个人登录凭据单独交给这位成员。'),
    copyState,
  );
  dialog.footer.append(
    button('显示 / 隐藏', () => {
      value.type = value.type === 'password' ? 'text' : 'password';
    }),
    button(
      '复制登录凭证',
      async () => {
        try {
          await navigator.clipboard.writeText(secret);
          copyState.textContent = '已复制到剪贴板。';
        } catch {
          value.type = 'text';
          value.select();
          copyState.textContent = '浏览器未允许自动复制，请复制选中的凭证。';
        }
      },
      'button primary',
    ),
    button('已保存，关闭', () => dialog.close()),
  );
  dialog.dialog.addEventListener(
    'close',
    () => {
      value.value = '';
      if (!ctx.signal.aborted) ctx.refresh();
    },
    { once: true },
  );
}
async function changeMember(
  ctx: ViewContext,
  session: Session,
  pending: MemberPending,
  recovery?: MemberPending,
): Promise<{ member: Member; credential?: string }> {
  assertSession(ctx, session);
  if (session.identity.member.role !== 'maintainer') throw new Error('只有管理员可以管理成员。');
  await replaceMemberPending(ctx, session, recovery ?? null, pending);
  assertSession(ctx, session);
  if (!sameMemberPending(memberPending(session), pending))
    throw new Error('成员操作记录已经变化，本页尚未发送。请读取成员目录后核对。');
  const path =
    '/api/team/members' +
    (pending.kind === 'add'
      ? ''
      : '/' +
        encodeURIComponent(pending.id) +
        (['rotate', 'revoke'].includes(pending.kind) ? '/' + pending.kind : ''));
  const payload =
    pending.kind === 'add'
      ? { id: pending.id, name: pending.name, role: pending.role }
      : pending.kind === 'edit'
        ? {
            expectedCredentialVersion: pending.expectedCredentialVersion,
            expectedUpdatedAt: pending.expectedUpdatedAt,
            name: pending.name,
            role: pending.role,
          }
        : { expectedCredentialVersion: pending.expectedCredentialVersion };
  try {
    const result = await api<{ member: Member; credential?: string }>(path, {
      method: pending.kind === 'edit' ? 'PATCH' : 'POST',
      body: JSON.stringify(payload),
    });
    if (
      result.member?.id !== pending.id ||
      result.member.status !== (pending.kind === 'revoke' ? 'revoked' : 'active') ||
      result.member.credentialVersion !==
        (pending.kind === 'add'
          ? 1
          : (pending.expectedCredentialVersion ?? 0) + (pending.kind === 'rotate' ? 1 : 0)) ||
      (['add', 'edit'].includes(pending.kind) &&
        (result.member.name !== pending.name || result.member.role !== pending.role)) ||
      (['add', 'rotate'].includes(pending.kind) && !/^[a-f0-9]{64}$/i.test(result.credential || ''))
    )
      throw new Error('服务未返回可核对的成员结果，请先读取成员目录。');
    if (ctx.signal.aborted || credential() !== session.credential)
      throw new Error('登录页面已变化，请在成员页核对此操作。');
    await replaceMemberPending(
      ctx,
      session,
      pending,
      null,
      pending.kind === 'add' ? pending : recovery?.kind === 'add' ? recovery : undefined,
    );
    assertSession(ctx, session);
    return result;
  } catch (error) {
    const status = (error as any)?.status;
    const code = (error as any)?.data?.error?.code;
    const rejected =
      (status === 400 && code === 'invalid_request') ||
      (status === 401 && code === 'unauthorized') ||
      (status === 403 && code === 'forbidden') ||
      (status === 404 && code === 'not_found') ||
      (status === 413 && code === 'too_large') ||
      (status === 409 && code === 'last_maintainer');
    if (rejected && !ctx.signal.aborted)
      await replaceMemberPending(ctx, session, pending, recovery ?? null);
    throw error;
  }
}
function memberOperation(
  ctx: ViewContext,
  session: Session,
  member: Member,
  kind: 'rotate' | 'revoke',
  recovery?: MemberPending,
): void {
  const dialog = scopedDialog(
    ctx,
    kind === 'rotate' ? '重置 ' + member.name + ' 的登录凭证' : '撤销 ' + member.name + ' 的访问',
  );
  const state = el('div', { className: 'error', role: 'alert' });
  dialog.body.append(
    el(
      'p',
      {},
      kind === 'rotate'
        ? '重置后旧凭证立即失效。新的凭证会只显示一次，你可以复制给这位成员。'
        : '撤销后这位成员无法继续登录或提交。已经发表的需求、成果和讨论会保留。',
    ),
    state,
  );
  const confirm = button(
    kind === 'rotate' ? '重置登录凭证' : '撤销访问',
    async () => {
      confirm.disabled = true;
      try {
        const result = await changeMember(
          ctx,
          session,
          {
            marker: requestId(),
            kind,
            id: member.id,
            name: member.name,
            role: member.role,
            expectedCredentialVersion: member.credentialVersion,
          },
          recovery,
        );
        dialog.close();
        if (kind === 'rotate' && result.credential)
          credentialDialog(ctx, session, result.member, result.credential);
        else {
          notify('成员访问已撤销。', 'success');
          ctx.refresh();
        }
      } catch (error) {
        if (ctx.signal.aborted) return;
        state.replaceChildren(el('p', {}, message(error)));
        if (memberPending(session))
          state.append(
            button('读取目录并核对', () => {
              dialog.close();
              ctx.refresh();
            }),
          );
        else confirm.disabled = false;
      }
    },
    kind === 'rotate' ? 'button primary' : 'button danger',
  );
  dialog.footer.append(button('取消', dialog.close), confirm);
}
function memberEditor(ctx: ViewContext, session: Session, member?: Member): void {
  const key =
    'team-member-editor:' +
    session.identity.workspace.id +
    ':' +
    session.identity.member.id +
    ':' +
    (member?.id || 'new');
  const draft = readDraft<{ id: string; name: string; role: Role }>(key) || {
    id: member?.id || requestId(),
    name: member?.name || '',
    role: member?.role || 'contributor',
  };
  const dialog = scopedDialog(ctx, member ? '编辑成员' : '添加成员');
  const name = textInput(draft.name);
  const role = selected<Role>(
    [
      ['contributor', '贡献者'],
      ['reviewer', '审阅者'],
      ['viewer', '只读成员'],
      ['maintainer', '管理员'],
    ],
    draft.role,
  );
  const saveDraftFields = () =>
    saveDraft(key, { id: draft.id, name: name.value, role: role.value });
  name.addEventListener('input', saveDraftFields);
  role.addEventListener('change', saveDraftFields);
  const error = el('div', { className: 'error', role: 'alert' });
  dialog.body.append(
    field('成员姓名', name),
    field('角色', role, '角色决定此成员在团队中的可用操作。'),
  );
  if (!member)
    dialog.body.append(
      el('p', { className: 'muted' }, '创建成功后会显示这位成员的个人登录凭证，由你复制交给对方。'),
    );
  dialog.body.append(error);
  if (member && (draft.name !== member.name || draft.role !== member.role))
    dialog.body.prepend(
      el(
        'section',
        { className: 'panel status' },
        el(
          'p',
          {},
          '已恢复本机草稿。当前成员为：' +
            member.name +
            ' · ' +
            roles[member.role] +
            '。请对照后保存。',
        ),
      ),
    );
  const save = button(
    member ? '保存成员' : '创建成员并取得凭证',
    async () => {
      if (!name.value.trim()) {
        error.textContent = '请填写成员姓名。';
        return;
      }
      save.disabled = true;
      name.disabled = true;
      role.disabled = true;
      const submittedDraft = { id: draft.id, name: name.value, role: role.value as Role };
      saveDraftFields();
      try {
        const pending: MemberPending = {
          marker: requestId(),
          kind: member ? 'edit' : 'add',
          id: draft.id,
          name: name.value.trim(),
          role: role.value as Role,
          ...(member
            ? {
                expectedCredentialVersion: member.credentialVersion,
                expectedUpdatedAt: member.updatedAt,
              }
            : {}),
        };
        const result = await changeMember(ctx, session, pending);
        try {
          await clearMemberEditorDraft(ctx, session, key, submittedDraft);
        } catch (cleanupError) {
          if (!ctx.signal.aborted) notify(message(cleanupError), 'error');
        }
        assertSession(ctx, session);
        dialog.close();
        if (result.credential) credentialDialog(ctx, session, result.member, result.credential);
        else {
          notify('成员已更新。', 'success');
          ctx.refresh();
        }
      } catch (failure) {
        if (ctx.signal.aborted) return;
        error.replaceChildren(el('p', {}, message(failure)));
        if (memberPending(session))
          error.append(
            button('读取目录并核对', () => {
              dialog.close();
              ctx.refresh();
            }),
          );
        else {
          save.disabled = false;
          name.disabled = false;
          role.disabled = false;
        }
      }
    },
    'button primary',
  );
  save.disabled = !!memberPending(session);
  dialog.footer.append(
    button('稍后继续', () => {
      saveDraftFields();
      dialog.close();
    }),
    save,
  );
}
function memberRecovery(ctx: ViewContext, session: Session, members: Member[]): HTMLElement | null {
  let pending: MemberPending | null;
  try {
    pending = memberPending(session);
  } catch (error) {
    return el('section', { className: 'panel error' }, message(error));
  }
  if (!pending) return null;
  const original = pending;
  const found = members.find((member) => member.id === original.id);
  const state = el('p', { className: 'muted' });
  const controls = el('div', { className: 'actions' }, button('重新读取成员目录', ctx.refresh));
  const continueFromCurrent = (label: string, next: () => void) => {
    const action = button(
      label,
      async () => {
        action.disabled = true;
        try {
          await replaceMemberPending(ctx, session, original, null, original);
          assertSession(ctx, session);
          next();
        } catch (error) {
          if (!ctx.signal.aborted) {
            state.textContent = message(error);
            action.disabled = false;
          }
        }
      },
      'button primary',
    );
    controls.append(action);
  };
  if (
    (original.kind === 'revoke' && found?.status === 'revoked') ||
    (original.kind === 'edit' && found?.name === original.name && found.role === original.role)
  ) {
    state.textContent =
      '当前目录已显示目标状态。你可以核对当前成员后继续；这不代表已找回原提交的响应。';
    continueFromCurrent('确认当前状态并继续', () => {
      notify('已核对当前成员状态。', 'success');
      ctx.refresh();
    });
  } else if (found?.status === 'active') {
    state.textContent =
      original.kind === 'add'
        ? '此标识的成员“' +
          found.name +
          '”已存在。原响应中的凭据无法再次读取；请核对姓名和角色后明确重置，取得新的个人登录凭据。'
        : original.kind === 'rotate'
          ? found.credentialVersion > (original.expectedCredentialVersion || 0)
            ? '目录显示凭据版本已经更新。若未收到新凭据，请核对当前成员后明确再次重置。'
            : '目录中的凭据版本尚未变化。你可以使用已核对的版本明确重置。'
          : '当前成员与原提交不同，请查看当前状态后继续操作。';
    if (['add', 'rotate'].includes(original.kind) && found.id !== session.identity.member.id)
      controls.append(
        button(
          '重新生成登录凭证',
          () => memberOperation(ctx, session, found, 'rotate', original),
          'button primary',
        ),
      );
    else if (original.kind === 'revoke' && found.id !== session.identity.member.id)
      controls.append(
        button(
          '按当前版本撤销',
          () => memberOperation(ctx, session, found, 'revoke', original),
          'button danger',
        ),
      );
    else if (original.kind === 'edit')
      continueFromCurrent('查看当前成员并重新编辑', () => memberEditor(ctx, session, found));
  } else if (!found && original.kind === 'add') {
    state.textContent =
      '目录中暂未找到这位成员。可以稍后再核对，或明确恢复同一次创建；成员标识、姓名和角色保持原提交内容。';
    const retry = button('重试同一次创建', async () => {
      retry.disabled = true;
      try {
        const result = await changeMember(ctx, session, original, original);
        if (result.credential) credentialDialog(ctx, session, result.member, result.credential);
      } catch (error) {
        if (!ctx.signal.aborted) state.textContent = message(error) + ' 请重新读取目录核对。';
      } finally {
        if (!ctx.signal.aborted) retry.disabled = false;
      }
    });
    controls.append(retry);
  } else {
    state.textContent =
      found?.status === 'revoked'
        ? '成员已经撤销，原凭据不能恢复。可以确认当前状态，再根据需要创建新的成员。'
        : '暂时无法找到该成员，请再次核对目录。';
    if (found?.status === 'revoked') continueFromCurrent('确认已撤销状态', ctx.refresh);
  }
  return el(
    'section',
    { className: 'panel status' },
    el('h3', {}, '成员管理操作等待核对'),
    state,
    controls,
  );
}
async function renderMembers(ctx: ViewContext, session: Session): Promise<void> {
  const result = await api<{ members: Member[] }>('/api/team/members', { signal: ctx.signal });
  if (ctx.signal.aborted) return;
  const members = result.members;
  const actor = session.identity.member;
  const logout = button('退出当前身份', async () => {
    assertSession(ctx, session);
    logout.disabled = true;
    try {
      await api('/api/team/session/logout', { method: 'POST', body: '{}' });
      setAccessToken('');
      location.assign('/app#signedout=1');
    } catch (error) {
      logout.disabled = false;
      notify(message(error), 'error');
    }
  });
  let blocked = false;
  try {
    blocked = !!memberPending(session);
  } catch {
    blocked = true;
  }
  const add = button('添加成员', () => memberEditor(ctx, session), 'button primary');
  add.disabled = blocked;
  ctx.content.replaceChildren(
    pageHeader(
      '成员与权限',
      session.identity.workspace.name +
        ' · ' +
        members.filter((member) => member.status === 'active').length +
        ' 位有效成员',
      actor.role === 'maintainer' ? [add, logout] : [logout],
    ),
    teamTabs('members'),
  );
  const ownGuide = memberAccessGuide(location.origin, session.identity);
  ctx.content.append(
    el(
      'section',
      { className: 'panel stack', 'aria-label': '当前成员权限与加入方式' },
      el('h2', {}, '当前身份：' + actor.name + ' · ' + ownGuide.roleLabel),
      el('p', {}, ownGuide.permissions),
      el('p', { className: 'muted' }, ownGuide.nextSteps),
      el(
        'div',
        { className: 'actions' },
        link('查看项目', '/app/projects', 'button secondary'),
        link('查看团队资料', '/app/resources', 'button secondary'),
      ),
      el('p', { className: 'muted' }, ownGuide.credentialLifetime),
    ),
  );
  if (actor.role === 'maintainer') {
    const recovery = memberRecovery(ctx, session, members);
    if (recovery) ctx.content.append(recovery);
  }
  const table = el(
    'table',
    { className: 'data-table' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        ['成员', '角色', '状态', '更新于', ...(actor.role === 'maintainer' ? ['管理'] : [])].map(
          (label) => el('th', {}, label),
        ),
      ),
    ),
  );
  const rows = el('tbody');
  for (const member of members) {
    const row = el(
      'tr',
      {},
      el(
        'td',
        {},
        el('strong', {}, member.name),
        member.id === actor.id ? el('span', { className: 'muted' }, ' · 我') : null,
      ),
      el('td', {}, roles[member.role]),
      el(
        'td',
        {},
        badge(
          member.status === 'active' ? '有效' : '已撤销',
          member.status === 'active' ? 'green' : 'neutral',
        ),
      ),
      el('td', { className: 'muted' }, formatDate(member.updatedAt)),
    );
    if (actor.role === 'maintainer') {
      const controls = el('div', { className: 'actions' });
      if (member.status === 'active') {
        controls.append(
          button('加入说明', () => memberAccessDialog(ctx, session, member), 'button quiet small'),
        );
        const actions = [
          button('编辑', () => memberEditor(ctx, session, member), 'button quiet small'),
        ];
        if (member.id !== actor.id)
          actions.push(
            button(
              '重置凭证',
              () => memberOperation(ctx, session, member, 'rotate'),
              'button quiet small',
            ),
            button(
              '撤销',
              () => memberOperation(ctx, session, member, 'revoke'),
              'button quiet small',
            ),
          );
        for (const action of actions) {
          action.disabled = blocked;
          controls.append(action);
        }
      } else controls.append(el('span', { className: 'muted' }, '历史身份保留'));
      row.append(el('td', {}, controls));
    }
    rows.append(row);
  }
  table.append(rows);
  ctx.content.append(el('section', { className: 'panel table-wrap' }, table));
  ctx.content.append(
    el(
      'section',
      { className: 'panel stack' },
      el('h2', {}, '角色可做什么'),
      el(
        'div',
        { className: 'table-wrap' },
        el(
          'table',
          { className: 'data-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              ['角色', '需求与成果', '审阅与反馈', '团队资料'].map((label) => el('th', {}, label)),
            ),
          ),
          el(
            'tbody',
            {},
            el(
              'tr',
              {},
              el('th', {}, '管理员'),
              el('td', {}, '创建、编辑、提交、管理负责人'),
              el('td', {}, '反馈、审阅、处理反馈'),
              el('td', {}, '创建与维护'),
            ),
            el(
              'tr',
              {},
              el('th', {}, '贡献者'),
              el('td', {}, '创建、编辑、提交、接手需求'),
              el('td', {}, '反馈；负责需求的反馈处理'),
              el('td', {}, '阅读'),
            ),
            el(
              'tr',
              {},
              el('th', {}, '审阅者'),
              el('td', {}, '阅读'),
              el('td', {}, '反馈、记录审阅结论'),
              el('td', {}, '阅读'),
            ),
            el(
              'tr',
              {},
              el('th', {}, '只读成员'),
              el('td', {}, '阅读'),
              el('td', {}, '阅读'),
              el('td', {}, '阅读'),
            ),
          ),
        ),
      ),
    ),
  );
}
async function renderWorkList(ctx: ViewContext, session: Session): Promise<void> {
  const actor = session.identity.member;
  const home = ctx.route[0] === 'home';
  const defaultView = home
    ? actor.role === 'reviewer'
      ? 'review'
      : actor.role === 'viewer'
        ? 'all'
        : 'mine'
    : 'all';
  const active = ctx.query.get('view') || defaultView;
  const query = ctx.query.get('q')?.trim() || '';
  const projectId = ctx.query.get('project');
  let project: { id: string; name: string; workIds: string[] } | undefined;
  if (projectId && projectId !== 'unassigned') {
    const catalog = await api<{ projects: { id: string; name: string; workIds: string[] }[] }>(
      '/api/product/catalog',
      { signal: ctx.signal },
    );
    project = catalog.projects.find((item) => item.id === projectId);
    if (!project) {
      ctx.content.replaceChildren(
        emptyState(
          '找不到这个项目',
          '项目可能已移除，或当前身份无权读取。',
          link('返回团队需求', '/app/team/requirements', 'button secondary'),
        ),
      );
      return;
    }
  }
  if (ctx.signal.aborted) return;
  const params = new URLSearchParams({ limit: '50', view: active });
  if (query) params.set('q', query);
  if (projectId) params.set('project', projectId);
  const endpoint = '/api/team/work?' + params;
  const base = home ? '/app' : '/app/team/requirements';
  const actions: Node[] = canWrite(actor)
    ? [button('创建需求', () => requirementEditor(ctx, session), 'button primary')]
    : [];
  if (home) actions.push(link('查看全部需求', '/app/team/requirements', 'button secondary'));
  ctx.content.replaceChildren(
    pageHeader(
      project
        ? project.name + ' · 团队需求'
        : projectId === 'unassigned'
          ? '未归入项目的需求'
          : home
            ? '我的工作'
            : '团队需求',
      home
        ? actor.role === 'reviewer'
          ? '先查看团队待审阅的成果。可以切换筛选，查看其他需求。'
          : actor.role === 'viewer'
            ? '以只读身份查看团队需求、成果与进展。'
            : '先查看你负责或等待你接手的需求，也可以查找团队其他工作。'
        : '查找需求、查看负责人，继续成果审阅和反馈。',
      actions,
    ),
    teamTabs('requirements'),
  );
  const pending = pendingNotice(ctx, session);
  if (pending) ctx.content.append(pending);
  const uploadPending = artifactPendingNotice(ctx, session);
  if (uploadPending) ctx.content.append(uploadPending);
  if (project)
    ctx.content.append(
      link('← 项目概览', '/app/projects/' + encodeURIComponent(project.id), 'row-link'),
    );
  const search = textInput(query, 200);
  search.type = 'search';
  search.placeholder = '搜索需求、验收标准或负责人';
  search.setAttribute('aria-label', '搜索团队需求');
  const view = selected(
    [
      ['all', '全部需求'],
      ['mine', '我负责 / 待我接手'],
      ['created', '我发起的'],
      ['unclaimed', '待接手'],
      ['review', '团队待审阅'],
      ['feedback', '有未处理反馈'],
    ],
    active,
  );
  view.setAttribute('aria-label', '需求筛选');
  const submit = () => {
    const next = new URLSearchParams();
    if (search.value.trim()) next.set('q', search.value.trim());
    next.set('view', view.value);
    if (projectId) next.set('project', projectId);
    const href = base + '?' + next;
    if (href === location.pathname + location.search) ctx.refresh();
    else ctx.navigate(href);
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
    button('搜索', submit),
  );
  view.addEventListener('change', submit);
  const resetQuery = new URLSearchParams();
  if (projectId) resetQuery.set('project', projectId);
  const resetHref = base + (resetQuery.size ? '?' + resetQuery : '');
  const toolbar = el('div', { className: 'toolbar' }, searchForm, view);
  if (query || active !== defaultView) toolbar.append(link('清空筛选', resetHref, 'button quiet'));
  const rowHref = (row: WorkRow, tab?: string) => {
    const query = new URLSearchParams();
    if (projectId) query.set('project', projectId);
    if (tab) query.set('tab', tab);
    return requirementHref(row.requirement.id) + (query.size ? '?' + query : '');
  };
  const listing = workList<WorkRow>(ctx, {
    errorAction: (error) =>
      (error as { status?: number })?.status === 401 ? button('重新登录', ctx.refresh) : undefined,
    key: 'team:' + session.identity.workspace.id + ':' + actor.id + ':' + endpoint,
    load: async (cursor, signal) => {
      assertSession(ctx, session);
      const result = await api<WorkListPage<WorkRow>>(
        endpoint + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
        { signal },
      );
      assertSession(ctx, session);
      return result;
    },
    id: (row) => row.requirement.id,
    emptyTitle:
      active === 'mine' && !query
        ? '目前没有你负责或等待你接手的需求'
        : query || active !== 'all'
          ? '没有符合条件的需求'
          : projectId
            ? '项目还没有关联团队需求'
            : '从一个明确的交付需求开始',
    emptyDescription:
      active === 'mine' && !query
        ? '可以查看全部需求，或在有权限的需求中接手工作。'
        : query || active !== 'all'
          ? '调整关键词或筛选条件，查找其他需求。'
          : projectId
            ? '在项目中创建或关联需求，团队便可在同一处查看交付与资料。'
            : '写下预期结果和验收标准，让负责人和审阅者围绕同一份约定协作。',
    emptyAction: () =>
      canWrite(actor) && !query && active === 'all'
        ? button('创建需求', () => requirementEditor(ctx, session), 'button primary')
        : link(
            '查看全部需求',
            '/app/team/requirements' +
              (projectId ? '?project=' + encodeURIComponent(projectId) : ''),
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
            ['需求', '负责人', '待处理', '最近更新'].map((label) =>
              el('th', { scope: 'col' }, label),
            ),
          ),
        ),
        el(
          'tbody',
          {},
          rows.map((row) =>
            el(
              'tr',
              {},
              el(
                'td',
                {},
                link(
                  row.requirement.title,
                  rowHref(
                    row,
                    active === 'review'
                      ? 'results'
                      : active === 'feedback'
                        ? 'feedback'
                        : undefined,
                  ),
                  'row-link',
                ),
                el('p', { className: 'muted' }, excerpt(row.requirement.outcome, 120)),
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
                !row.summary.pendingCandidateCount && !row.summary.openFeedbackCount
                  ? row.summary.delivery?.state === 'accepted'
                    ? link(
                        row.summary.delivery.totalCount === 0
                          ? '整体审阅通过'
                          : '已交付 · ' +
                              row.summary.delivery.acceptedCount +
                              '/' +
                              row.summary.delivery.totalCount +
                              ' 已验收',
                        rowHref(row, 'results'),
                        'button quiet small',
                      )
                    : row.summary.delivery
                      ? el(
                          'span',
                          { className: 'muted' },
                          row.summary.delivery.state === 'needs-work' ? '交付待修改' : '交付待验收',
                        )
                      : el('span', { className: 'muted' }, '尚未交付')
                  : null,
              ),
              el('td', { className: 'muted' }, formatDate(row.requirement.updatedAt)),
            ),
          ),
        ),
      ),
  });
  ctx.content.append(toolbar, listing.element);
  await listing.load();
}
function eventCard(
  event: TeamEvent,
  requirement: Requirement,
  candidates: Candidate[],
  session: Session,
  ctx: ViewContext,
  owner: Actor | null,
  handling: Handling[],
): HTMLElement {
  const current =
    event.requirementRevision === requirement.contentRevision &&
    event.appliesToCurrentRequirement &&
    !event.supersededBy;
  const card = el(
    'article',
    { className: 'card stack' },
    el(
      'div',
      { className: 'section-heading' },
      el('strong', {}, event.actor.name),
      badge(operationNames[event.kind]),
      el('span', { className: 'muted' }, formatDate(event.createdAt)),
      !current ? badge('历史记录') : null,
    ),
  );
  const data = event.data;
  if (event.kind === 'feedback') card.append(prose(String(data.text || '')));
  else if (event.kind === 'decision') {
    if (data.kind === 'candidate' || data.kind === 'acceptance')
      card.append(
        badge(
          verdictNames[data.verdict] || '审阅结论',
          data.verdict === 'accepted'
            ? 'green'
            : data.verdict === 'needs-work'
              ? 'amber'
              : 'neutral',
        ),
        data.kind === 'acceptance'
          ? el(
              'strong',
              {},
              current
                ? acceptanceItems(requirement).find((item) => item.id === data.acceptanceId)
                    ?.text || '逐项验收记录'
                : '当时版本的逐项验收记录',
            )
          : el('small', { className: 'muted' }, '整体审阅记录'),
        prose(String(data.reason || '')),
      );
    else
      card.append(
        el('h3', {}, String(data.question || '需求问题')),
        prose(String(data.answer || '')),
        el('p', { className: 'muted' }, '依据：' + String(data.reason || '')),
      );
  } else if (event.kind === 'created' || event.kind === 'revised')
    card.append(
      el(
        'p',
        {},
        String(data.reason || (event.kind === 'created' ? '建立交付约定' : '更新需求内容')),
      ),
      el(
        'details',
        {},
        el('summary', {}, '查看当时的需求内容'),
        el('h3', {}, String(data.content?.title || '')),
        prose(String(data.content?.outcome || '')),
        el(
          'ul',
          {},
          acceptanceItems({
            acceptance: data.content?.acceptance || [],
            contentRevision: event.requirementRevision,
          }).map((item) => el('li', {}, item.text)),
        ),
      ),
    );
  else if (event.kind === 'responsibility') {
    const names: Record<string, string> = {
      claim: '接手此需求',
      offer: '发起交接' + (data.to?.name ? '给 ' + data.to.name : ''),
      accept: '接受交接',
      cancel: '取消交接',
      release: '释放负责人',
    };
    card.append(el('p', {}, names[data.action] || '更新负责人'), prose(String(data.reason || '')));
  } else if (event.kind === 'feedback-handling')
    card.append(
      badge(handlingNames[data.state as Handling['state']] || '处理反馈'),
      prose(String(data.summary || '')),
    );
  else if (event.kind === 'candidate') {
    card.append(
      prose(String(data.summary || '')),
      candidateReference(data as Candidate, requirement.id),
    );
  }
  const selectedResult = (selection: Selection, label: string) => {
    const query = new URLSearchParams({
      tab: 'results',
      candidate: selection.id,
      candidateDigest: selection.digest,
    });
    const project = ctx.query.get('project');
    if (project) query.set('project', project);
    return link(label, requirementHref(requirement.id) + '?' + query, 'button quiet small');
  };
  if (data.candidate?.id && data.candidate?.digest) {
    const candidate = candidates.find(
      (item) => item.id === data.candidate.id && item.digest === data.candidate.digest,
    );
    card.append(
      el(
        'p',
        { className: 'muted' },
        candidate ? '针对成果：' + excerpt(candidate.summary, 100) : '针对提交时选定的成果版本',
      ),
      el(
        'p',
        { className: 'meta' },
        event.requirementRevision === requirement.contentRevision &&
          event.appliesToCurrentRequirement
          ? '对应当前需求版本的成果，保留提交时选定的版本。'
          : '对应历史需求版本的成果，不代表当前需求已经完成。',
      ),
      selectedResult(
        data.candidate as Selection,
        event.kind === 'feedback-handling' ? '查看修复成果' : '查看对应成果',
      ),
    );
  }
  const actionable =
    event.kind === 'feedback' ||
    (event.kind === 'decision' &&
      ['candidate', 'acceptance'].includes(data.kind) &&
      data.verdict === 'needs-work');
  if (actionable) {
    const latest = handling.find((item) => item.feedback.id === event.id);
    if (latest)
      card.append(
        el(
          'div',
          { className: 'panel' },
          badge(handlingNames[latest.state], latest.state === 'addressed' ? 'green' : 'neutral'),
          prose(latest.summary),
          el(
            'small',
            { className: 'muted' },
            latest.actor.name + ' · ' + formatDate(latest.createdAt),
          ),
          latest.candidate
            ? el(
                'div',
                { className: 'stack' },
                el(
                  'p',
                  { className: 'meta' },
                  latest.appliesToCurrentRequirement
                    ? '本次处理关联的修复成果，保留处理时选定的版本。'
                    : '历史处理关联的修复成果，不代表当前需求已经完成。',
                ),
                selectedResult(latest.candidate, '查看修复成果'),
              )
            : null,
        ),
      );
    if (
      current &&
      (session.identity.member.role === 'maintainer' || owner?.id === session.identity.member.id)
    )
      card.append(
        button(latest ? '更新处理结果' : '处理反馈', () =>
          handlingEditor(
            ctx,
            session,
            requirement,
            event,
            candidates.filter(
              (candidate) => candidate.requirementRevision === requirement.contentRevision,
            ),
            latest,
          ),
        ),
      );
  }
  return card;
}
async function renderRequirement(ctx: ViewContext, session: Session, id: string): Promise<void> {
  const detail = await api<{ requirement: Requirement; events: Page<TeamEvent> }>(
    requirementPath(id),
    { signal: ctx.signal },
  );
  if (ctx.signal.aborted) return;
  const requirement = detail.requirement;
  const actor = session.identity.member;
  const observations = await Promise.allSettled([
    api<{
      requirementId: string;
      revision: number;
      contentRevision: number;
      responsibility: Responsibility;
    }>(requirementPath(id) + '/responsibility', { signal: ctx.signal }),
    api<Page<TeamEvent>>(requirementPath(id) + '/events?kind=candidate&order=desc&limit=50', {
      signal: ctx.signal,
    }),
    api<{ requirementId: string; revision: number; contentRevision: number; items: Handling[] }>(
      requirementPath(id) + '/feedback-handling',
      { signal: ctx.signal },
    ),
    api<Page<TeamEvent>>(requirementPath(id) + '/events?order=desc&limit=50', {
      signal: ctx.signal,
    }),
    api<{ projects: ProjectTarget[] }>('/api/product/catalog', { signal: ctx.signal }),
  ]);
  if (ctx.signal.aborted) return;
  const stateResult = observations[0];
  const candidateResult = observations[1];
  const handlingResult = observations[2];
  const eventResult = observations[3];
  const catalogResult = observations[4];
  const assignedProjects =
    catalogResult.status === 'fulfilled'
      ? catalogResult.value.projects.filter((project) => project.workIds.includes(id))
      : [];
  const requestedProjectId = ctx.query.get('project');
  const project = requestedProjectId
    ? assignedProjects.find((item) => item.id === requestedProjectId)
    : assignedProjects.length === 1
      ? assignedProjects[0]
      : undefined;
  const state =
    stateResult.status === 'fulfilled' &&
    stateResult.value.revision === requirement.revision &&
    stateResult.value.contentRevision === requirement.contentRevision
      ? stateResult.value.responsibility
      : null;
  const candidateEvents = candidateResult.status === 'fulfilled' ? candidateResult.value.items : [];
  const handling =
    handlingResult.status === 'fulfilled' && handlingResult.value.revision === requirement.revision
      ? handlingResult.value.items
      : [];
  const events =
    eventResult.status === 'fulfilled' ? [...eventResult.value.items] : [...detail.events.items];
  let eventCursor =
    eventResult.status === 'fulfilled' ? eventResult.value.nextCursor : detail.events.nextCursor;
  let candidateCursor =
    candidateResult.status === 'fulfilled' ? candidateResult.value.nextCursor : null;
  const candidateReferences = () => candidateEvents.map((event) => event.data as Candidate);
  const currentCandidates = () =>
    candidateEvents
      .filter(
        (event) =>
          event.requirementRevision === requirement.contentRevision &&
          event.appliesToCurrentRequirement &&
          !event.supersededBy,
      )
      .map((event) => event.data as Candidate);
  const selectedTab = ctx.query.get('tab');
  const active =
    selectedTab && ['overview', 'results', 'feedback', 'discussion'].includes(selectedTab)
      ? selectedTab
      : candidateEvents.length
        ? 'results'
        : 'overview';
  const initialSelection =
    !ctx.query.has('candidate') && !ctx.query.has('candidateDigest')
      ? (candidateEvents[0]?.data as Candidate | undefined)
      : undefined;
  const tabHref = (tab: string, selected?: Candidate | null) => {
    const query = new URLSearchParams({ tab });
    if (requestedProjectId) query.set('project', requestedProjectId);
    else if (project) query.set('project', project.id);
    if (selected) {
      query.set('candidate', selected.id);
      query.set('candidateDigest', selected.digest);
    } else if (selected !== null) {
      const candidateId = ctx.query.get('candidate') || initialSelection?.id;
      const candidateDigest = ctx.query.get('candidateDigest') || initialSelection?.digest;
      if (candidateId) query.set('candidate', candidateId);
      if (candidateDigest) query.set('candidateDigest', candidateDigest);
    }
    return requirementHref(id) + '?' + query;
  };
  const backQuery = new URLSearchParams();
  if (requestedProjectId || project) backQuery.set('project', requestedProjectId || project!.id);
  ctx.content.replaceChildren(
    el(
      'div',
      { className: 'actions team-breadcrumbs' },
      link(
        '← 返回需求列表',
        workReturnHref(
          project
            ? '/app/projects/' + encodeURIComponent(project.id)
            : '/app/team/requirements' + (backQuery.size ? '?' + backQuery : ''),
        ),
        'row-link',
      ),
      project
        ? link(project.name, '/app/projects/' + encodeURIComponent(project.id), 'badge')
        : null,
    ),
    pageHeader(
      requirement.title,
      '需求 v' + requirement.contentRevision + ' · 更新于 ' + formatDate(requirement.updatedAt),
    ),
  );
  const pending = pendingNotice(ctx, session);
  if (pending) ctx.content.append(pending);
  const uploadPending = artifactPendingNotice(ctx, session);
  if (uploadPending) ctx.content.append(uploadPending);
  const responsibility = el('section', { className: 'panel stack' });
  const management = el('details', { className: 'team-management' }, el('summary', {}, '需求管理'));
  const managementActions = el('div', { className: 'actions' });
  if (canWrite(actor))
    managementActions.append(
      button('编辑需求', () => requirementEditor(ctx, session, requirement)),
    );
  if (!state)
    responsibility.append(
      el('h3', {}, '负责人状态暂未同步'),
      el('p', { className: 'muted' }, '其他成员可能刚刚更新了需求。刷新后可继续接手或交接。'),
      button('刷新', ctx.refresh),
    );
  else {
    responsibility.append(
      el('span', { className: 'muted' }, '负责人'),
      el('h3', {}, state.owner?.name || '等待接手'),
    );
    if (!state.owner && canWrite(actor))
      responsibility.append(
        button(
          '由我负责',
          () => responsibilityEditor(ctx, session, requirement, state, 'claim'),
          'button primary',
        ),
      );
    if (state.owner && (state.owner.id === actor.id || actor.role === 'maintainer')) {
      if (!state.pendingHandoff)
        managementActions.append(
          button('交接', () => responsibilityEditor(ctx, session, requirement, state, 'offer')),
          button(
            '释放负责人',
            () => responsibilityEditor(ctx, session, requirement, state, 'release'),
            'button quiet',
          ),
        );
      else
        managementActions.append(
          button('取消交接', () =>
            responsibilityEditor(ctx, session, requirement, state, 'cancel'),
          ),
        );
    }
    if (state.pendingHandoff) {
      responsibility.append(
        el(
          'p',
          {},
          '等待 ' +
            state.pendingHandoff.to.name +
            ' 接手；' +
            state.pendingHandoff.from.name +
            ' 继续负责。',
        ),
        prose(state.pendingHandoff.reason),
      );
      if (state.pendingHandoff.to.id === actor.id)
        responsibility.append(
          button(
            '接受交接',
            () => responsibilityEditor(ctx, session, requirement, state, 'accept'),
            'button primary',
          ),
        );
    }
  }
  if (managementActions.childElementCount) management.append(managementActions);
  const actionPanel = el(
    'section',
    { className: 'panel stack action-panel' },
    el('h3', {}, '当前工作'),
    el('p', { className: 'muted' }, '以需求 v' + requirement.contentRevision + ' 的约定为准。'),
  );
  if (!candidateEvents.length)
    actionPanel.append(
      el(
        'p',
        { className: 'muted' },
        state?.owner?.id === actor.id
          ? '你负责这项需求。准备并提交成果后，团队即可审阅。'
          : state?.owner
            ? state.owner.name + ' 正在负责交付。你可以补充需求或反馈，成果提交后再审阅。'
            : canReview(actor) && !canWrite(actor)
              ? '等待执行成员接手并提交成果。成果出现后，可在此记录审阅结论。'
              : '需求已提交，等待执行成员接手。负责执行的成员可选择“由我负责”；提出需求无需先配置本机工程。',
      ),
    );
  if (candidateEvents.length && active !== 'results')
    actionPanel.append(
      link(canReview(actor) ? '审阅成果' : '查看成果', tabHref('results'), 'button primary'),
    );
  if (canWrite(actor))
    actionPanel.append(
      button(
        '提交成果',
        () => candidateEditor(ctx, session, requirement),
        !candidateEvents.length && state?.owner?.id === actor.id
          ? 'button primary'
          : 'button secondary',
      ),
    );
  if (canFeedback(actor))
    actionPanel.append(button('发表反馈', () => feedbackEditor(ctx, session, requirement)));
  if (!canWrite(actor) && !canReview(actor) && !canFeedback(actor))
    actionPanel.append(el('p', { className: 'muted' }, '当前身份可阅读需求、成果与处理记录。'));
  if (managementActions.childElementCount) actionPanel.append(management);
  const context = el(
    'aside',
    { className: 'team-context', 'aria-label': '需求上下文与操作' },
    responsibility,
    actionPanel,
    el(
      'section',
      { className: 'panel stack' },
      el('h3', {}, '交付约定'),
      el('p', { className: 'muted' }, excerpt(requirement.outcome, 200)),
      el('p', { className: 'meta' }, requirement.acceptance.length + ' 条验收标准'),
      link('查看完整约定', tabHref('overview'), 'row-link'),
    ),
  );
  if (requestedProjectId && requestedProjectId !== 'unassigned' && !project)
    context.prepend(
      el(
        'p',
        { className: 'notice' },
        '当前未能核对这项需求与所选项目的关联。可以返回原项目列表确认。',
      ),
    );
  const tabs = el(
    'nav',
    { className: 'tabs', 'aria-label': '需求详情' },
    ...(
      [
        ['results', '成果与审阅'],
        ['feedback', '反馈'],
        ['overview', '交付约定'],
        ['discussion', '讨论与历史'],
      ] as const
    ).map(([key, label]) => link(label, tabHref(key), 'tab' + (active === key ? ' active' : ''))),
  );
  const body = el('div', { className: 'stack' });
  ctx.content.append(
    el(
      'div',
      { className: 'team-workspace' },
      el('main', { className: 'team-main' }, tabs, body),
      context,
    ),
  );
  if (active === 'overview') {
    body.append(
      el(
        'section',
        { className: 'panel stack' },
        el('h2', {}, '预期结果'),
        prose(requirement.outcome),
        el('h2', {}, '验收标准'),
        requirement.acceptance.length
          ? el(
              'ol',
              { className: 'prose' },
              acceptanceItems(requirement).map((item) => el('li', {}, item.text)),
            )
          : el(
              'p',
              { className: 'muted' },
              '尚未填写验收标准。负责人可编辑需求，补充可确认的交付条件。',
            ),
      ),
    );
    if (requirement.businessSource) {
      const source = requirement.businessSource;
      body.append(
        el(
          'section',
          { className: 'panel stack' },
          el('h2', {}, '业务来源'),
          el('p', {}, source.system + ' · ' + source.reference),
          source.observedVersion
            ? el('p', { className: 'muted' }, '记录时版本：' + source.observedVersion)
            : null,
          safeExternal(source.url) ? link('打开来源事项', source.url!, 'button secondary') : null,
        ),
      );
    }
    if (canReview(actor))
      body.append(button('记录需求决策', () => questionEditor(ctx, session, requirement)));
    const decisions = events.filter(
      (event) =>
        event.kind === 'decision' &&
        event.data.kind === 'requirement' &&
        event.appliesToCurrentRequirement &&
        !event.supersededBy,
    );
    if (decisions.length)
      body.append(
        el('h2', {}, '已确认的需求问题'),
        ...decisions.map((event) =>
          eventCard(
            event,
            requirement,
            candidateReferences(),
            session,
            ctx,
            state?.owner || null,
            handling,
          ),
        ),
      );
  } else if (active === 'results') {
    const requestedId = ctx.query.get('candidate');
    const requestedDigest = ctx.query.get('candidateDigest');
    let selectionError: string | null = null;
    if (requestedDigest && !requestedId)
      selectionError = '成果版本信息不完整，请重新选择一个版本。';
    if (requestedId) {
      try {
        if (requestedDigest && !/^[a-f0-9]{64}$/.test(requestedDigest))
          throw new Error('指定成果的校验信息无效。');
        const observed = await api<{ requirementId: string; event: TeamEvent }>(
          requirementPath(id) +
            '/candidates/' +
            encodeURIComponent(requestedId) +
            (requestedDigest ? '?digest=' + encodeURIComponent(requestedDigest) : ''),
          { signal: ctx.signal },
        );
        if (ctx.signal.aborted) return;
        if (
          observed.requirementId !== id ||
          observed.event.kind !== 'candidate' ||
          observed.event.data.id !== requestedId ||
          (requestedDigest && observed.event.data.digest !== requestedDigest)
        )
          throw new Error('返回的成果与指定版本不一致。');
        const index = candidateEvents.findIndex((item) => item.data.id === requestedId);
        if (index === -1) candidateEvents.push(observed.event);
        else candidateEvents[index] = observed.event;
      } catch (error) {
        if (ctx.signal.aborted) return;
        selectionError =
          (error as any)?.status === 404
            ? '找不到指定的成果版本。请核对原链接，或主动选择另一个版本。'
            : message(error);
      }
    }
    const selectedId = requestedId || candidateEvents[0]?.data.id || null;
    const cards = el('div', { className: 'stack' });
    const draw = () => {
      cards.replaceChildren();
      if (candidateResult.status === 'rejected')
        cards.append(
          el(
            'section',
            { className: 'notice' },
            el('p', {}, '成果版本列表暂时无法读取。' + message(candidateResult.reason)),
            button('重试读取列表', ctx.refresh),
          ),
        );
      if (candidateEvents.length) {
        const choices = el('select', { className: 'input', 'aria-label': '选择成果版本' });
        if (selectionError && requestedId)
          choices.append(el('option', { value: requestedId }, '指定版本 · 暂时无法读取'));
        for (const event of [...candidateEvents].sort((a, b) => b.sequence - a.sequence)) {
          const candidate = event.data as Candidate;
          const current =
            event.appliesToCurrentRequirement &&
            !event.supersededBy &&
            candidate.requirementRevision === requirement.contentRevision;
          choices.append(
            el(
              'option',
              { value: candidate.id },
              formatDate(event.createdAt) +
                ' · ' +
                event.actor.name +
                ' · ' +
                candidate.digest.slice(0, 8) +
                (current ? '' : ' · 历史需求') +
                ' · ' +
                excerpt(candidate.summary, 40),
            ),
          );
        }
        choices.value = String(selectedId || '');
        choices.addEventListener('change', () => {
          const candidate = candidateEvents.find((item) => item.data.id === choices.value)?.data as
            Candidate | undefined;
          if (candidate) ctx.navigate(tabHref('results', candidate));
        });
        cards.append(
          el(
            'div',
            { className: 'candidate-version-picker' },
            el('label', {}, '成果版本'),
            choices,
          ),
        );
      }
      if (selectionError) {
        cards.append(
          emptyState('指定成果暂时无法打开', selectionError, button('重新读取此版本', ctx.refresh)),
          link('查看当前可用成果', tabHref('results', null), 'button secondary'),
        );
        return;
      }
      const event = candidateEvents.find((item) => item.data.id === selectedId);
      if (!event) {
        if (candidateResult.status === 'fulfilled')
          cards.append(
            emptyState(
              '还没有提交成果',
              '提交可阅读的文档、制品或代码审阅链接，团队便可按标准逐项验收。',
              canWrite(actor)
                ? button(
                    '提交成果',
                    () => candidateEditor(ctx, session, requirement),
                    'button primary',
                  )
                : undefined,
            ),
          );
        return;
      }
      const candidate = event.data as Candidate;
      const current =
        event.requirementRevision === requirement.contentRevision &&
        event.appliesToCurrentRequirement &&
        !event.supersededBy;
      if (!requestedId) {
        const url = new URL(location.href);
        url.searchParams.set('tab', 'results');
        url.searchParams.set('candidate', candidate.id);
        url.searchParams.set('candidateDigest', candidate.digest);
        history.replaceState(history.state, '', url.pathname + url.search);
      }
      const card = el(
        'article',
        { className: 'panel stack' },
        el(
          'div',
          { className: 'section-heading' },
          el('h2', {}, '交付成果'),
          badge(
            (current ? '需求 v' : '历史需求 v') + candidate.requirementRevision,
            current ? 'blue' : 'neutral',
          ),
        ),
        prose(candidate.summary),
        el('p', { className: 'meta' }, event.actor.name + ' · ' + formatDate(event.createdAt)),
        candidateReference(candidate, requirement.id),
      );
      if (!current)
        card.append(
          el(
            'p',
            { className: 'notice' },
            '正在查看历史版本。这里的成果与验收记录不会代表当前需求已经完成。',
          ),
        );
      const controls = el('div', { className: 'actions' });
      const comparisonChoice = (item: TeamEvent) => {
        const data = item.data as Candidate;
        return {
          id: data.id,
          digest: data.digest,
          requirementRevision: data.requirementRevision,
          label:
            formatDate(item.createdAt) +
            ' · ' +
            item.actor.name +
            ' · ' +
            data.digest.slice(0, 8) +
            ' · ' +
            excerpt(data.summary, 40),
        };
      };
      controls.append(
        button(
          '对照另一版成果',
          () =>
            openCandidateComparison(ctx, {
              requirementId: requirement.id,
              requirementRevision: requirement.contentRevision,
              selected: comparisonChoice(event),
              choices: candidateEvents.map(comparisonChoice),
              hasEarlier: !!candidateCursor,
            }),
          'button secondary',
        ),
      );
      if (current && canFeedback(actor))
        controls.append(
          button('对此版成果提反馈', () => feedbackEditor(ctx, session, requirement, candidate)),
        );
      card.append(
        controls,
        acceptanceReview(ctx, session, requirement, event, current),
        el(
          'details',
          {},
          el('summary', {}, '版本与来源'),
          el('p', { className: 'meta' }, '来源版本：' + candidate.sourceRevision),
          el('p', { className: 'meta' }, '成果版本：' + candidate.artifactRevision),
          el('p', { className: 'meta' }, '内容摘要：' + candidate.digest),
        ),
      );
      cards.append(card);
    };
    const seenCursors = new Set<string>();
    const more = button('加载更早的成果', async () => {
      if (!candidateCursor || seenCursors.has(candidateCursor)) return;
      const cursor = candidateCursor;
      more.disabled = true;
      try {
        const next = await api<Page<TeamEvent>>(
          requirementPath(id) +
            '/events?kind=candidate&order=desc&limit=50&cursor=' +
            encodeURIComponent(cursor),
          { signal: ctx.signal },
        );
        if (ctx.signal.aborted) return;
        seenCursors.add(cursor);
        for (const item of next.items)
          if (!candidateEvents.some((event) => event.id === item.id)) candidateEvents.push(item);
        candidateCursor =
          next.nextCursor && !seenCursors.has(next.nextCursor) ? next.nextCursor : null;
        more.hidden = !candidateCursor;
        draw();
      } finally {
        more.disabled = false;
      }
    });
    more.hidden = !candidateCursor;
    body.append(cards, more);
    draw();
  } else {
    if (handlingResult.status === 'rejected')
      body.append(
        el(
          'p',
          { className: 'error', role: 'status' },
          '反馈处理状态暂时无法读取。讨论内容仍可查看；刷新后可核对处理进展。',
        ),
      );
    const feedbackOnly = active === 'feedback';
    body.append(el('h2', {}, feedbackOnly ? '反馈与处理进展' : '讨论与历史'));
    if (eventResult.status === 'rejected')
      body.append(
        el(
          'p',
          { className: 'notice' },
          '历史记录暂未更新，下面保留首次读取的记录。刷新后可重新核对。',
        ),
      );
    const feed = el('div', { className: 'stack' });
    const draw = () => {
      const visible = [...events]
        .filter(
          (event) =>
            !feedbackOnly ||
            event.kind === 'feedback' ||
            event.kind === 'feedback-handling' ||
            (event.kind === 'decision' &&
              ['candidate', 'acceptance'].includes(event.data.kind) &&
              event.data.verdict === 'needs-work'),
        )
        .sort((a, b) => b.sequence - a.sequence);
      feed.replaceChildren(
        ...visible.map((event) =>
          eventCard(
            event,
            requirement,
            currentCandidates(),
            session,
            ctx,
            state?.owner || null,
            handling,
          ),
        ),
      );
      if (!visible.length)
        feed.append(
          emptyState(
            feedbackOnly ? '当前记录中没有反馈' : '还没有讨论记录',
            eventCursor
              ? '还有较早记录未读取，可继续加载核对。'
              : feedbackOnly
                ? '对需求或某一版成果提出反馈后，可在这里跟进处理。'
                : '团队操作与讨论会保留在这里。',
            feedbackOnly && canFeedback(actor)
              ? button('发表反馈', () => feedbackEditor(ctx, session, requirement))
              : undefined,
          ),
        );
    };
    const more = button(feedbackOnly ? '加载更早的反馈记录' : '加载更早的讨论', async () => {
      if (!eventCursor) return;
      more.disabled = true;
      try {
        const next = await api<Page<TeamEvent>>(
          requirementPath(id) +
            '/events?order=desc&limit=50&cursor=' +
            encodeURIComponent(eventCursor),
          { signal: ctx.signal },
        );
        if (ctx.signal.aborted) return;
        for (const item of next.items)
          if (!events.some((event) => event.id === item.id)) events.push(item);
        eventCursor = next.nextCursor;
        more.hidden = !eventCursor;
        draw();
      } finally {
        more.disabled = false;
      }
    });
    more.hidden = !eventCursor;
    body.append(feed, more);
    draw();
  }
}

export async function renderTeam(ctx: ViewContext): Promise<void> {
  if (ctx.mode !== 'team') {
    ctx.content.replaceChildren(
      pageHeader('团队协作', '共享需求、交付成果和知识资料；个人开发在本地继续。'),
      emptyState(
        '打开团队空间开始协作',
        '使用团队服务入口及管理员分配给你的个人凭证登录。团队连接由本地工作空间统一管理。',
      ),
    );
    return;
  }
  try {
    const session = await readTeamSession(ctx);
    const { identity } = session;
    if (ctx.route[1] === 'artifacts' && ctx.route[2])
      await renderArtifact(ctx, session, ctx.route[2]);
    else if (ctx.route[1] === 'requirements' && ctx.route[2])
      await renderRequirement(ctx, session, ctx.route[2]);
    else if (ctx.query.get('tab') === 'members') await renderMembers(ctx, session);
    else {
      await renderWorkList(ctx, session);
      if (!ctx.signal.aborted && ctx.query.get('new') === '1' && canWrite(identity.member)) {
        const url = new URL(location.href);
        url.searchParams.delete('new');
        history.replaceState(history.state, '', url.pathname + url.search);
        await requirementEditor(ctx, session);
      }
    }
  } catch (error) {
    if (ctx.signal.aborted) return;
    if ((error as any)?.status === 401) throw error;
    ctx.content.replaceChildren(
      pageHeader('团队协作'),
      emptyState(
        (error as any)?.status === 401
          ? '请重新登录团队空间'
          : (error as any)?.status === 404
            ? ctx.route[1] === 'artifacts'
              ? '找不到这份附件'
              : '找不到这个需求'
            : '团队内容暂时无法加载',
        message(error),
        button('重试', ctx.refresh),
      ),
    );
  }
}
