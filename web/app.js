import { reviewSheet } from './review-sheet.js';
import { shareDialog } from './share-dialog.js';
import { bindText } from './label.js';
import { isReviewDiff } from './answer.js';
import { declaredBases, patchReview } from './patch-review.js';
import { sitePanel } from './site.js';
import { flowPanel } from './flow.js';
import { reproduce, reproduceComparison } from './reproduce.js';
import { experienceSession } from './experience.js';
import { firstPlan, buttonReview, linkedScope } from './first-plan.js';
import { arrangeStart } from './start.js';
import {
  checkContinuation,
  checkDelivery,
  deliveryMarker,
  readHistory,
  recoveryCommand,
  turnPanel,
} from './return.js';
import { homeDesk, projectScope, pinControl, projectNotice } from './continuity.js';
import { rehearsalPanel } from './trial-ui.js';
import {
  decide,
  proposalFor,
  investigation,
  resultConflict,
  scopeRule,
  scopeFor,
  scopeSummary,
} from './decision.js';
import { rehearsal } from './rehearsal.js';
import { artifactPanel } from './artifacts.js';
import { briefPicker, briefSummary } from './brief.js';
import { consumerPanel, inspectionForAction } from './consumer.js';
const byId = (id) => document.getElementById(id);
const main = byId('main'),
  nav = byId('nav'),
  modal = byId('editor');
function readPrivateLink(switching = false) {
  if (!location.hash.startsWith('#key=')) return;
  const entry = new URLSearchParams(location.hash.slice(1));
  const secret = entry.getAll('key').length === 1 && entry.get('key');
  const ids = entry.getAll('work');
  const route =
    secret && ids.length === 1 && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(ids[0])
      ? '#work/' + ids[0]
      : '';
  window.history.replaceState(null, '', location.pathname + route);
  if (switching && secret !== sessionStorage.getItem('access')) logout();
  if (secret) sessionStorage.setItem('access', secret);
  else sessionStorage.removeItem('access');
}
readPrivateLink();
let user,
  revision = 0,
  timer,
  expiryTimer,
  session = 0;
const h = (tag, cls, ...pieces) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...pieces.filter((piece) => piece != null));
  return el;
};
const el = (tag, ...pieces) => h(tag, '', ...pieces);
const text = (s, cls = '') => h('p', cls, s);
const sub = (s) => text(s, 'sub');
const card = (...nodes) => h('section', 'card', ...nodes);
const actions = (...nodes) => h('div', 'actions', ...nodes);
const line = (...nodes) => h('div', 'line', ...nodes);
const caption = (s) => h('span', 'caption', s);
const tag = (s, cls = '') => h('span', 'tag ' + cls, s);
const date = (n) => new Date(n).toLocaleString('zh-CN', { hour12: false });
const uid = () => crypto.randomUUID();
function link(name, href, cls = '') {
  const a = h('a', cls, name);
  a.href = href;
  return a;
}
function note(s) {
  clearTimeout(timer);
  byId('message').textContent = s;
  timer = setTimeout(() => byId('message').replaceChildren(), 5500);
}
function showError(err) {
  if (err?.staleSession) return;
  if (err?.status === 401 || (err?.status === 403 && err.code === 'UNAVAILABLE')) {
    logout();
    return;
  }
  const notice = projectNotice(err);
  const message = notice || err.message || '未完成，请检查连接后再试。';
  if (modal.open) {
    modal.querySelector('.error').textContent = message;
    modal.querySelector('.pending')?.scrollIntoView({ block: 'nearest' });
  } else {
    const error = main.querySelector('[role=alert]') || h('div', 'card error');
    error.role = 'alert';
    error.replaceChildren(
      text(message),
      err.status === 409 && !notice ? button('重新读取当前版本', refresh) : '',
    );
    main.prepend(error);
    error.scrollIntoView();
  }
}
function button(label, fn, style = '') {
  const b = h('button', style, label);
  b.type = 'button';
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (error) {
      showError(error);
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
function field(label, value = '', options = {}) {
  const input = el(options.options ? 'select' : options.rows ? 'textarea' : 'input');
  if (options.options)
    for (const [v, name] of Object.entries(options.options)) input.add(new Option(name, v));
  if (options.rows) input.rows = options.rows;
  if (options.type) input.type = options.type;
  input.value = value ?? '';
  input.required = !options.optional;
  if (options.max) input.maxLength = options.max;
  if (options.placeholder) input.placeholder = options.placeholder;
  const wrap = el('label', el('span', label), input);
  return { wrap, input, read: () => input.value.trim() };
}
function details(title, data) {
  return el('details', el('summary', title), el('pre', JSON.stringify(data, null, 2)));
}
function popup(title, nodes, submitName, handler, { focusHeading = false } = {}) {
  const submit = h('button', 'main', submitName);
  submit.type = 'submit';
  const form = el(
    'form',
    ...nodes,
    h('p', 'error'),
    actions(
      submit,
      button('取消', () => modal.close()),
    ),
  );
  form.querySelector('.error').role = 'alert';
  const head = el('h2', title);
  head.id = 'dialog-title';
  if (focusHeading) {
    head.tabIndex = -1;
    head.autofocus = true;
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    form.querySelector('[data-confirmed-elsewhere]')?.remove();
    try {
      evidenceMonitor?.requireCurrent();
      const done = await handler(form, submit);
      if (done !== false && form.isConnected && !form.querySelector('[data-confirmed-elsewhere]'))
        modal.close();
    } catch (err) {
      if (form.isConnected) showError(err);
    } finally {
      submit.disabled =
        submit.hasAttribute('data-waiting-for') || submit.hasAttribute('data-spent');
    }
  };
  modal.replaceChildren(head, form);
  modal.showModal();
  if (document.querySelector('.pending')) pendingBar();
  // Long reviews open at their heading, outside the form. Enter must not grant permission.
  if (focusHeading) {
    head.focus({ preventScroll: true });
    modal.scrollTop = 0;
  }
  return { form, submit };
}
async function api(path, body, timeout = body && path.startsWith('delivery/') ? 45000 : 15000) {
  const before = session;
  // Time spent consuming a partial response counts towards the same deadline.
  const signal = AbortSignal.timeout(timeout);
  let res, result;
  try {
    res = await fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      credentials: 'omit',
      signal,
      headers: {
        Authorization: 'Bearer ' + (sessionStorage.getItem('access') || ''),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    result = await res.json();
  } catch {
    if (before !== session) throw Object.assign(Error('身份已更换'), { staleSession: true });
    if (signal.aborted)
      throw Error('等待工作区响应超时。已经发送的操作仍可能在运行，请核对原请求。');
    if (res) throw Error('未收到完整的工作区回复，请核对原请求。');
    throw Error('暂时无法连接工作区。若提交时断线，请核对原请求。');
  }
  if (before !== session) throw Object.assign(Error('身份已更换'), { staleSession: true });
  if (!res.ok) {
    const valid =
      result?.status === res.status &&
      typeof result?.code === 'string' &&
      typeof result?.message === 'string';
    throw Object.assign(Error(valid ? result.message : '工作区未返回有效的处理结果。'), {
      code: valid ? result.code : undefined,
      status: res.status,
    });
  }
  return result;
}
const has = (role) => user.roles.includes(role);
const canManageRegressions = () =>
  user.team && !user.accessLimit && (has('owner') || has('contributor'));
const target = (w) => ({
  work: w.work,
  expected: w.seq,
  rev: w.rev,
  window: w.window,
  candidate: w.candidate,
});
const keyOf = (cell) => ({ combination: cell.combination, check: cell.check });
// Only the workspace can decide whether observations still apply. The clock
// tells us when to stop presenting a decision until it has been checked again.
let evidenceMonitor;
function stopMonitoring() {
  evidenceMonitor?.stop();
  evidenceMonitor = undefined;
}
function monitorResult(r, version, anchor) {
  stopMonitoring();
  const w = r.work;
  let deadline = Infinity;
  for (const cell of r.cells) {
    for (const fact of cell.facts) deadline = Math.min(deadline, fact.observedAt);
    // An excluded load can explain version drift only while it is still fresh.
    if (cell.inspection?.focus === 'components') {
      const source = cell.excluded.find((f) => f.fact.event === cell.inspection.event);
      if (source) deadline = Math.min(deadline, source.fact.observedAt);
    }
  }
  if (!Number.isFinite(deadline)) return;
  deadline += w.goal.freshnessSeconds * 1000;
  const route = location.hash;
  const active = () =>
    evidenceMonitor === watch &&
    revision === version &&
    anchor.isConnected &&
    (location.hash === route || location.hash === '#main');
  const notice = card();
  notice.setAttribute('role', 'status');
  notice.dataset.evidenceNotice = '';
  const dialogNote = h('div', 'warning');
  dialogNote.setAttribute('role', 'alert');
  let clock,
    serial = 0,
    hidden;
  function clear() {
    notice.remove();
    dialogNote.remove();
    for (const node of hidden || []) node.hidden = false;
    hidden = undefined;
  }
  function block(reason, retry) {
    if (!hidden)
      hidden = [...main.children].filter((node) => !node.hidden && node.tagName === 'SECTION');
    for (const node of hidden) node.hidden = true;
    notice.replaceChildren(text(reason, 'warning'));
    if (retry) notice.append(button('重新核对证据', check));
    main.prepend(notice);
    if (modal.open) {
      dialogNote.replaceChildren(text(reason + ' 当前输入已保留，请核对后再提交。'));
      if (retry) dialogNote.append(button('重新核对证据', check));
      modal.prepend(dialogNote);
    }
  }
  function schedule() {
    clearTimeout(clock);
    const wait = deadline - Date.now();
    if (wait <= 0) block('观察已到有效期，无法确认当前验收结论。', true);
    else
      clock = setTimeout(
        () => {
          if (!active()) return;
          if (Date.now() < deadline) schedule();
          else void check();
        },
        Math.min(wait, 2147483647),
      );
  }
  async function check() {
    if (!active()) return;
    const ticket = ++serial;
    block('正在重新核对观察与验收结论。', false);
    try {
      const now = await api('works/' + encodeURIComponent(w.work) + '/result', undefined, 10000);
      if (!active() || serial !== ticket) return;
      if (
        now.work.seq !== w.seq ||
        orderedRecord(now.scope) !== orderedRecord(r.scope) ||
        orderedRecord(now.work.agreement) !== orderedRecord(w.agreement) ||
        now.evidence !== r.evidence ||
        now.cells.some(
          (c, i) =>
            c.inspection?.event !== r.cells[i]?.inspection?.event ||
            c.inspection?.direct?.event !== r.cells[i]?.inspection?.direct?.event,
        ) ||
        now.action !== r.action ||
        now.accepted !== r.accepted ||
        now.mayReview !== r.mayReview
      ) {
        if (!modal.open) return refresh();
        block('工作或证据已变化。请先复制需要保留的内容，关闭窗口后查看最新结果。', false);
        modal.addEventListener(
          'close',
          () => {
            if (active() && serial === ticket) void refresh();
          },
          { once: true },
        );
        return;
      }
      clear();
      schedule();
    } catch (e) {
      if (!active() || serial !== ticket) return;
      if (e.status === 401 || e.status === 403) return logout();
      block('暂时无法核对当前证据，验收结论待确认。', true);
    }
  }
  const watch = {
    check,
    active,
    offline() {
      if (!active()) return;
      serial++;
      block('连接中断，验收结论待确认。', true);
    },
    requireCurrent() {
      if (!active()) return;
      if (Date.now() >= deadline && !hidden) void check();
      if (hidden) throw Error('证据尚未核实，暂不能提交。请保留输入并核对当前工作。');
    },
    stop() {
      clearTimeout(clock);
      dialogNote.remove();
    },
  };
  evidenceMonitor = watch;
  schedule();
}
function watchExpiry() {
  clearTimeout(expiryTimer);
  const until = Math.min(
    user?.accessLimit?.expiresAt ?? Infinity,
    user?.projectExpiresAt ?? Infinity,
  );
  if (!Number.isFinite(until)) return;
  const remaining = until - Date.now();
  if (remaining <= 0) {
    logout();
    note('本次授权已到期，请联系项目所有者。');
    return;
  }
  expiryTimer = setTimeout(watchExpiry, Math.min(remaining, 2147483647));
}
function logout() {
  stopMonitoring();
  clearTimeout(expiryTimer);
  sending = checking = undefined;
  session++;
  sessionStorage.removeItem('access');
  user = undefined;
  revision++;
  modal.replaceChildren();
  byId('message').replaceChildren();
  if (modal.open) modal.close();
  nav.replaceChildren();
  byId('identity').replaceChildren();
  byId('project').replaceChildren();
  const key = field('访问凭证', '', { type: 'password' });
  key.input.autocomplete = 'off';
  const enter = el('button', '打开工作区');
  enter.className = 'main';
  const form = el('form', key.wrap, enter);
  form.onsubmit = async (e) => {
    e.preventDefault();
    sessionStorage.setItem('access', key.read());
    await refresh();
  };
  main.replaceChildren(
    card(
      el('h1', '连接工作区'),
      text('使用本机启动时提供的链接，或填写团队管理员分配的凭证。'),
      form,
    ),
  );
}
function go(route) {
  if (location.hash === '#' + route) return refresh();
  location.hash = route;
}
function pendingKey({ project, actor }) {
  return 'pending/' + project + '/' + actor;
}
let sending, checking;
function pendingForUser() {
  if (!user) return null;
  const item = JSON.parse(sessionStorage.getItem(pendingKey(user)) || 'null');
  return item &&
    item.actor === user.actor &&
    item.project === user.project &&
    item.epoch === user.epoch
    ? item
    : null;
}
function outstanding(pending) {
  return pendingForUser()?.requestId === pending.requestId;
}
function forget(pending) {
  sessionStorage.removeItem(pendingKey(pending));
  for (const control of document.querySelectorAll('button[data-waiting-for]')) {
    if (control.dataset.waitingFor !== pending.requestId) continue;
    delete control.dataset.waitingFor;
    control.disabled = control.hasAttribute('data-spent');
  }
  document.querySelector('.pending')?.remove();
}
function requireReceipt() {
  evidenceMonitor?.requireCurrent();
  if (pendingForUser()) {
    pendingBar();
    throw Error('上一次提交仍待核对，请先查询原操作。');
  }
}
// A receipt describes the resulting version. Never store the form, file or credentials here.
function expectedReceipt(command, scope) {
  const { work, type, expected } = command;
  const { actor, project, epoch } = user;
  const pending = {
    requestId: uid(),
    work,
    type,
    actor,
    project,
    epoch,
    seq: expected + 1,
    rev: scope.rev,
    window: scope.window,
    candidate: scope.candidate,
  };
  if (type === 'close' && command.confirmed) pending.retest = command.confirmed;
  if (type === 'open' || type === 'revise') {
    pending.rev = type === 'open' ? 1 : scope.rev + 1;
    // A direct, reviewed launch only opens a delivery. Store the intended
    // actions, never the goal text, in the recoverable operation marker.
    pending.openScope = command.goal ? scopeFor(command.goal) : scope.agreement.scope;
    if (!command.goal) pending.source = scope.agreement.source;
    pending.window = 1;
    pending.candidate = null;
  } else if (type === 'restart' || type === 'reconcile') pending.window++;
  return pending;
}
async function matchesAgreement(agreement, identity, expected, saved = false) {
  const { project, work } = identity;
  const { rev, event, source, rule, scope, seal } = agreement ?? {};
  return (
    (rule === scopeRule || (saved && rule === 'scope-v1')) &&
    rev === identity.rev &&
    Number.isSafeInteger(event) &&
    event >= rev &&
    (rev !== 1 || event === 1) &&
    event <= identity.seq &&
    /^[a-f0-9]{64}$/.test(source) &&
    source ===
      (identity.goal
        ? await sha256(new TextEncoder().encode(orderedRecord(identity.goal)))
        : identity.source) &&
    !!scope &&
    orderedRecord(scope) === orderedRecord(expected) &&
    seal ===
      (await sha256(
        new TextEncoder().encode(orderedRecord({ project, work, rev, event, rule, source, scope })),
      ))
  );
}
async function matchesReceipt(receipt, pending) {
  return (
    receipt &&
    ['requestId', 'work', 'actor', 'epoch', 'seq', 'type', 'rev', 'window', 'candidate'].every(
      (key) => receipt[key] === pending[key],
    ) &&
    Number.isSafeInteger(receipt.at) &&
    receipt.at > 0 &&
    (pending.type === 'open' || pending.type === 'revise'
      ? receipt.agreement?.event === pending.seq &&
        (await matchesAgreement(receipt.agreement, pending, pending.openScope))
      : receipt.agreement === undefined) &&
    (pending.type === 'close'
      ? Number.isSafeInteger(receipt.retest?.event) &&
        receipt.retest.event > 0 &&
        receipt.retest.event < receipt.seq &&
        /^[0-9a-f]{64}$/.test(receipt.retest.finding) &&
        (!pending.retest ||
          (receipt.retest.event === pending.retest.event &&
            receipt.retest.finding === pending.retest.finding))
      : receipt.retest === undefined)
  );
}
// Only the form that initiated a request may be closed by its response.
// A different draft can be open by the time either the POST or lookup returns.
const editing = new WeakSet();
document.addEventListener('input', (event) => {
  const editor = event.target.closest?.('form');
  if (editor) editing.add(editor);
});
async function confirmChange(pending, version, message) {
  const current = modal.open ? modal.querySelector('form') : main.querySelector('form');
  const origin =
    current?.querySelector('button[data-waiting-for]')?.dataset.waitingFor === pending.requestId;
  const keep = current && ((modal.open && !origin) || editing.has(current));
  forget(pending);
  if (keep) {
    current.querySelector('[data-confirmed-elsewhere]')?.remove();
    const status = text(
      '原操作已确认 · ' +
        pending.work +
        ' 第 ' +
        pending.seq +
        ' 次变更。当前输入已保留。提交前请核对最新版本。',
      'card',
    );
    status.dataset.confirmedElsewhere = '';
    status.setAttribute('role', 'status');
    current.prepend(status);
    status.scrollIntoView({ block: 'nearest' });
    return false;
  }
  if (version !== revision) return false;
  if (modal.open) modal.close();
  note(message);
  await go('work/' + pending.work);
}
function editWork(w, change) {
  return submit({ ...change, work: w.work, expected: w.seq }, 'commands', undefined, w);
}
async function submit(command, path = 'commands', content, scope = command, opening) {
  if (!user) return false;
  requireReceipt();
  const pending = expectedReceipt(command, scope);
  const marker = opening ? deliveryMarker(user, command.work) : null;
  if (opening) {
    pending.requestId = opening.openRequest;
    pending.deliveryRequest = opening.request;
    marker.save(opening);
  }
  const { requestId } = pending;
  const version = revision;
  const form = modal.open ? modal.querySelector('form') : null;
  const control =
    form?.querySelector('button[type=submit]') ??
    (['open', 'revise'].includes(command.type) ? main.querySelector('[data-save-goal]') : null);
  if (control) editing.delete(control.form);
  if (command.goal) {
    // Inputs are trimmed as read. Hash the JSON sent on the wire, omitting
    // undefined optional fields just as the request serializer does.
    const goal = JSON.parse(JSON.stringify(command.goal));
    pending.source = await sha256(new TextEncoder().encode(orderedRecord(goal)));
    if (version !== revision || !control?.isConnected) return false;
    requireReceipt();
  }
  if (command.type === 'deliver') {
    const { components, configuration } = command.content;
    const identity = {
      components: [...components].sort((a, b) => (a.id < b.id ? -1 : 1)),
      configuration,
    };
    pending.candidate = await sha256(new TextEncoder().encode(orderedRecord(identity)));
    if (version !== revision || !form?.isConnected || !modal.open) return false;
    requireReceipt();
    pending.window = 1;
  }
  sessionStorage.setItem(pendingKey(pending), JSON.stringify(pending));
  // Keep the originating form locked if the write may have committed.
  // Only a matching receipt or an explicit manual resolution unlocks it.
  if (control) {
    control.form?.querySelector('[data-confirmed-elsewhere]')?.remove();
    control.dataset.waitingFor = requestId;
    control.disabled = true;
  }
  sending = requestId;
  byId('message').replaceChildren();
  const slow = setTimeout(() => {
    if (outstanding(pending)) pendingBar();
  }, 800);
  const artifact = command.type === 'attach' || command.type === 'detach';
  const request = { ...command, requestId };
  let savedOnly = false;
  try {
    const body = opening ?? (content === undefined ? request : { command: request, content });
    const receipt = await api(path, body, artifact ? 45000 : undefined);
    if (!(await matchesReceipt(receipt, pending)))
      throw Error(artifact ? '未能确认制品操作的回执。' : '未能确认操作回执。');
    if (opening) {
      const record = receipt.delivery;
      if (
        !record ||
        !['work', 'request', 'approval'].every((key) => record[key] === opening[key]) ||
        !['registered', 'saved'].includes(record.state)
      )
        throw Error('交付回执与本次授权不一致，请查原操作。');
      savedOnly = record.state === 'saved';
      if (savedOnly) marker.clear(opening.request);
    }
  } catch (e) {
    // A separate read may already have confirmed the write while this reply was in flight.
    if (e.staleSession || !outstanding(pending)) return false;
    if (e.code && [400, 401, 403, 404, 409, 413, 422].includes(e.status)) {
      forget(pending);
      if (opening) marker.clear(opening.request);
    } else {
      sending = undefined;
      pendingBar();
    }
    if (version !== revision || (modal.open && !form?.isConnected)) return false;
    throw e;
  } finally {
    clearTimeout(slow);
    if (sending === requestId) sending = undefined;
  }
  if (!outstanding(pending)) return false;
  return confirmChange(
    pending,
    version,
    opening
      ? savedOnly
        ? '工作已保存，本次交付未启动。请核对工程与计划。'
        : '工作已保存，正在读取本次交付。'
      : '已保存 · 第 ' + pending.seq + ' 次变更',
  );
}
async function lookup(pending) {
  if (!outstanding(pending) || checking === pending.requestId) return;
  checking = pending.requestId;
  const panel = document.querySelector('.pending');
  const dismiss = panel?.querySelector('.ghost');
  if (dismiss) dismiss.disabled = true;
  const slow = setTimeout(() => {
    if (panel?.isConnected && outstanding(pending))
      panel.querySelector('p').textContent = '正在查询原操作，不会再次提交。';
  }, 800);
  const version = revision;
  try {
    const receipt = await api('operations/' + encodeURIComponent(pending.requestId));
    if (!outstanding(pending)) return;
    const matches = await matchesReceipt(receipt, pending);
    if (!outstanding(pending)) return;
    if (!matches) {
      pendingBar('回执与原操作不符，请保留操作号继续核对。');
      return;
    }
    await confirmChange(pending, version, '已确认第 ' + receipt.seq + ' 次变更');
  } catch (err) {
    if (err.staleSession || !outstanding(pending)) return;
    if (err.status === 401 || err.status === 403) throw err;
    pendingBar(
      err.status === 404
        ? '暂未查到回执，操作仍可能在途。请稍后再查，不要重复提交。'
        : '暂时无法查询回执，请恢复连接后再查，不要重复提交。',
    );
  } finally {
    clearTimeout(slow);
    if (dismiss) dismiss.disabled = false;
    if (checking === pending.requestId) checking = undefined;
  }
}
function pendingBar(message) {
  const pending = pendingForUser();
  if (!pending) return;
  const waiting = sending === pending.requestId;
  document.querySelector('.pending')?.remove();
  const panel = h(
    'aside',
    'card pending',
    text(message || (waiting ? '正在等待提交回执，请勿重复提交。' : '上一次提交的结果待核对。')),
    sub('操作号 ' + pending.requestId),
    pending.deliveryRequest
      ? sub('交付请求 ' + pending.deliveryRequest + '。先查工作回执，再核对交付状态。')
      : null,
    actions(
      button('查询原操作', () => lookup(pending), 'main'),
      waiting
        ? null
        : button(
            '已人工核对，移除提示',
            () => {
              if (outstanding(pending) && checking !== pending.requestId) forget(pending);
            },
            'ghost',
          ),
    ),
  );
  panel.setAttribute('role', 'status');
  if (modal.open) modal.append(panel);
  else main.prepend(panel);
  panel.scrollIntoView({ block: 'nearest' });
}
modal.addEventListener('close', () => {
  if (modal.querySelector('.pending') && !modal.open) pendingBar();
});
function navigation(view) {
  const entries = [
    ['home', '我的工作'],
    ['incoming', '收到的反馈'],
    ['reported', '我反馈的问题'],
    ['mine', '分配给我审阅'],
    ['unassigned', '团队可认领'],
    ['archive', '归档'],
    ['tools', '工程与能力'],
  ];
  byId('identity').replaceChildren(user.actor, button('退出', logout, 'ghost'));
  byId('project').textContent =
    (user.team ? '团队' : '个人') +
    ' / ' +
    user.project +
    (user.accessLimit
      ? ' · 单项授权至 ' + date(user.accessLimit.expiresAt)
      : user.projectExpiresAt
        ? ' · 项目授权至 ' + date(user.projectExpiresAt)
        : '');
  nav.replaceChildren(caption('工作区'));
  for (const [k, name] of entries) {
    if (!user.team && ['mine', 'unassigned'].includes(k)) continue;
    const a = link(name, '#' + k);
    if (view === k || (view === 'work' && k === 'home')) a.setAttribute('aria-current', 'page');
    nav.append(a);
  }
}
const finishLabels = {
  diagnosis: '定位原因',
  change: '完成改动',
  preview: '可体验成果',
  release: '发布后核对',
  improvement: '改进团队能力',
};
const scopeLabels = {
  '': '按原话判断',
  read: '只读解释',
  tests: '调查，最多建议已有本机单测',
  'patch-text': '只给补丁文本，不改文件',
  patch: '可建议改动，不运行命令',
};
const resultLabels = {
  '': '按原话判断',
  explanation: '解释原因',
  patch: '只给补丁文本',
  both: '解释原因并附补丁文本',
};
function resultField(value) {
  const result = field('本次书面成果', value, { options: resultLabels, optional: true });
  result.input.autocomplete = 'off';
  return result;
}
function replyLabel(scope) {
  if (scope.explain) return '交回解释和补丁';
  return scope.outcome === 'patch' ? '交回补丁' : '交回调查结果';
}
function finishLabel(goal, scope = scopeFor(goal)) {
  if (scope.outcome === 'patch') return replyLabel(scope);
  if (scope.outcome === 'explanation') return finishLabels.diagnosis;
  return finishLabels[goal.finish];
}
const checkTypes = { review: '人工体验', automated: '独立工具检查' };
const categories = { required: '必要变化', protect: '保持不变', explore: '探索建议' };
const subjects = {
  web: '网页',
  api: '接口',
  runtime: '运行',
  experience: '体验',
  source: '源码',
  regression: '回归',
  device: '设备',
  data: '最终数据',
};
const stateLabels = { pass: '通过', fail: '失败', unknown: '尚缺依据', conflict: '结果冲突' };
const nextSteps = {
  'lookup-original': '上次验证已登记，尚未确认结束。请先核对原操作。',
  archived: '这项工作已归档',
  deliver: '等待第一份成果',
  explain: '交回定位依据和仍待确认的问题',
  'prepare-patch': '交回补丁和未验证项',
  'read-answer': '执行人已交回答复',
  'investigate-conflict': '相同条件下的检查结果相互矛盾',
  'trace-service': '先核对服务响应与实际运行实例',
  'trace-both': '页面请求与接口直连均未通过',
  'check-page': '核对页面实际显示与预期',
  'trace-client': '核对页面请求和加载的脚本',
  'trace-response': '核对浏览器收到的接口响应',
  'trace-selection': '核对筛选条件为何变化',
  'trace-outcome': '核对点开的对象与当前记录是否一致',
  'trace-render': '核对页面如何显示返回的数据',
  reproduce: '有检查未通过，先重现失败',
  'finish-reading': '检查记录未读全，暂时不能接受',
  'check-components': '先核对实际加载的版本',
  'resolve-rule': '先决定规则，或标明问题不适用',
  'collect-evidence': '还有待验证的事项',
  'retest-feedback': '等待复验原反馈',
  'address-review': '审阅人提出了修改意见',
  accepted: '本版已按当前目标接受',
  'assign-review': '等待认领审阅',
  review: '已具备审阅条件，等待你的决定',
  'await-review': '等待指定审阅人决定',
};
function continuity(version) {
  return {
    api,
    showError,
    text,
    el,
    h,
    link,
    line,
    sub,
    tag,
    date,
    popup,
    button,
    active: () => version === revision,
  };
}
function projectDirectories(scope) {
  if (!scope.links?.length) return sub(scope.root);
  return h(
    'div',
    'linked-directories',
    sub('主工程　' + scope.root),
    ...scope.links.map(({ id, root }) => sub('@' + id + '　' + root)),
  );
}

function sameRoots(profile, scope) {
  return (
    scope?.root === profile.root &&
    Array.isArray(profile.links) &&
    Array.isArray(scope.links) &&
    profile.links.length === scope.links.length &&
    profile.links.every(
      ({ id, root }, i) => id === scope.links[i]?.id && root === scope.links[i]?.root,
    )
  );
}

// The approval digest proves which preview is being displayed. Separately
// compare the preview and the actual editor instructions with the profile.
function matchesLinkedPlan(profile, { plan, prompt }) {
  const grants = plan.host.writeLinks;
  if (orderedRecord(grants) !== orderedRecord(profile.writeLinks)) return false;
  if (!profile.links && !plan.links && !prompt.links) return grants === undefined;
  if (
    !sameRoots(profile, plan) ||
    !sameRoots(profile, prompt) ||
    plan.links.length < 1 ||
    plan.links.length > 11 ||
    !Array.isArray(plan.writable) ||
    !plan.writable.length ||
    orderedRecord(profile.writable) !== orderedRecord(plan.writable)
  )
    return false;
  const ids = new Set(plan.links.map((l) => l.id));
  const roots = new Set([plan.root, ...plan.links.map((l) => l.root)]);
  if (
    grants !== undefined &&
    (!['codex', 'claude'].includes(plan.host.host) ||
      !Array.isArray(grants) ||
      !grants.length ||
      new Set(grants).size !== grants.length ||
      !grants.every((id) => ids.has(id)))
  )
    return false;
  if (
    ids.size !== plan.links.length ||
    roots.size !== ids.size + 1 ||
    !plan.links.every(
      ({ id, root }) =>
        typeof id === 'string' &&
        /^[a-z][a-z0-9-]{0,31}$/.test(id) &&
        typeof root === 'string' &&
        !!root,
    )
  )
    return false;
  if (
    !plan.writable.every((file) => {
      if (typeof file !== 'string' || file.includes('\\')) return false;
      const parts = file.split('/');
      if (file.startsWith('@') && !ids.has(parts.shift().slice(1))) return false;
      return parts.length && parts.every((p) => p && p !== '.' && p !== '..');
    })
  )
    return false;
  const inputs = new Set(plan.build.components.flatMap((c) => c.source));
  const edits = plan.writable.filter((file) => !plan.buildCommand || inputs.has(file));
  return orderedRecord(edits) === orderedRecord(prompt.writable);
}

async function verifyLinkedReview(binding, w, person) {
  const { preview, request, approval } = binding;
  const { digest, ...basis } = preview;
  const { work, actor, plan, prompt } = basis;
  const profile = person.delivery;
  if (
    !profile?.links &&
    !plan.links &&
    !prompt.links &&
    !profile?.writeLinks &&
    plan.host.writeLinks === undefined
  )
    return binding;
  const { brief, ...sentGoal } = work.goal;
  if (
    !profile ||
    !matchesLinkedPlan(profile, preview) ||
    typeof request !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(request) ||
    plan.host.host !== profile.host ||
    plan.maxRepairs !== profile.maxRepairs ||
    plan.work !== w.work ||
    prompt.work !== w.work ||
    prompt.revision !== w.rev ||
    orderedRecord(prompt.goal) !== orderedRecord(sentGoal) ||
    actor.actor !== person.actor ||
    actor.epoch !== person.epoch ||
    actor.project !== person.project ||
    !['project', 'work', 'seq', 'rev', 'window', 'candidate'].every((k) => w[k] === work[k]) ||
    digest !== approval ||
    (await sha256(new TextEncoder().encode(orderedRecord(basis)))) !== approval
  )
    throw Error('本次授权与工程、目标或预览不一致，请重新核对。');
  return binding;
}

function checkLocalDelivery(response, person, w, pending) {
  checkDelivery(response, person, w, pending);
  const job = response.delivery;
  if (pending && (job?.links || person.delivery?.links) && !sameRoots(person.delivery, job))
    throw Object.assign(Error('交付回执中的工程与本次授权不一致，请查原请求。'), {
      differentProjects: true,
    });
}

async function verifyFirstPlan(binding, goal, person, reproduced = false) {
  const { openRequest, request, approval, preview } = binding;
  const { work, plan, actor, prompt, digest, ...rest } = preview;
  const { updatedAt, windowOpened, ...initial } = work;
  const profile = person.delivery;
  const ids = [openRequest, request, work.work];
  const content = orderedRecord({
    ...rest,
    actor,
    plan,
    prompt,
    work: initial,
    first: { request, openRequest },
  });
  if (
    !ids.every((v) => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(v)) ||
    new Set(ids).size !== 3 ||
    !profile ||
    plan.root !== profile.root ||
    Boolean(prompt.reproduction) !== reproduced ||
    !matchesLinkedPlan(profile, preview) ||
    plan.host.host !== profile.host ||
    plan.maxRepairs !== profile.maxRepairs ||
    plan.work !== work.work ||
    work.project !== person.project ||
    actor.actor !== person.actor ||
    actor.epoch !== person.epoch ||
    actor.project !== person.project ||
    work.seq !== 1 ||
    work.rev !== 1 ||
    work.window !== 1 ||
    work.candidate !== null ||
    work.pending ||
    work.archived ||
    work.goal.executor !== person.actor ||
    work.goal.independent ||
    work.goal.pendingRule ||
    !deliveryFinish(work.goal.finish) ||
    investigation(work.goal) ||
    !(await matchesAgreement(work.agreement, work, {
      outcome: 'delivery',
      edit: 'workspace',
      run: 'verify',
    })) ||
    work.goal.detail !== goal ||
    !compareDelivery(profile, work.goal).ready ||
    prompt.work !== work.work ||
    orderedRecord(prompt.goal) !== orderedRecord(work.goal) ||
    digest !== approval ||
    (await sha256(new TextEncoder().encode(content))) !== approval
  )
    throw Error('本次授权与工程、目标或预览不一致，请重新核对。');
  return { work: work.work, request, openRequest, approval };
}
function composer(w, draft) {
  const goal = field('你希望用户能做什么？', w?.goal.detail || '', {
    rows: 3,
    max: 4000,
    optional: true,
    placeholder: '比如，按区域筛选班次，翻到第二页仍然只显示所选区域。',
  });
  const requested = resultField('');
  const readResult = () => (w ? w.goal.result : requested.read() || undefined);
  const ceiling = field('本次范围上限', '', { options: scopeLabels, optional: true });
  ceiling.input.autocomplete = 'off';
  const readLimit = () => (w ? w.goal.limit : ceiling.read() || undefined);
  const constrained = () => Boolean(readLimit() || readResult());
  const capTitle = el('summary');
  const capHelp = sub('先选要交回的内容，再按需限制能做的事。选择不授予权限，不随本机草稿保存。');
  capHelp.id = 'scope-help';
  const capPanel = el('details', capTitle, h('div', 'row', requested.wrap, ceiling.wrap), capHelp);
  const capNote = sub('');
  capNote.role = 'status';
  let picker,
    generated = '',
    derived = false,
    hadSelection = false,
    updateDraft,
    updateScope,
    edits = 0;
  goal.input.autocomplete = 'off';
  goal.input.addEventListener('input', (event) => {
    // Draft restoration dispatches an ordinary Event, never an InputEvent.
    // A ceiling belongs to this request, not the next one or a saved local draft.
    if (!w && (!goal.read() || (draft && !(event instanceof InputEvent)))) {
      requested.input.value = ceiling.input.value = '';
      capPanel.open = false;
    }
    generated = goal.input.value ? null : '';
    if (!goal.input.value) derived = false;
    else if (hadSelection && ['historyUndo', 'historyRedo'].includes(event.inputType))
      derived = true;
    edits++;
    updateDraft?.();
    updateScope?.();
  });
  for (const input of [requested.input, ceiling.input]) {
    input.setAttribute('aria-describedby', capHelp.id);
    input.addEventListener('change', () => {
      edits++;
      updateScope();
    });
  }
  picker = briefPicker({
    team: user.team,
    previous: w?.goal.brief,
    onChange() {
      edits++;
      if (!picker || w) return;
      if (generated !== null && goal.input.value === generated) {
        generated = picker.suggest();
        goal.input.value = generated;
        derived = !!generated;
        hadSelection ||= derived;
      }
      updateDraft?.();
      updateScope?.();
    },
  });
  if (draft) updateDraft = draft.connect(goal.input, () => derived || picker.hasMaterial());
  const direct =
    !w && !user.team && (user.delivery || user.site) && has('contributor') && has('verifier');
  const preview = h('button', direct ? 'ghost' : 'main', w ? '查看修订影响' : '查看建议');
  function authorizeFirst(binding, permit, live, unchanged, narrowed) {
    const summary = firstPlan(binding, {
      profile: user.delivery,
      narrowed,
      el,
      h,
      text,
      sub,
      tag,
      line,
      details,
      localPlanSummary,
      finishLabels,
      categories,
    });
    const edit = narrowed
      ? button(
          '返回调整范围',
          () => {
            if (!live() || !unchanged() || pendingForUser()) return;
            modal.close();
            narrowed.back();
          },
          'ghost',
        )
      : button(
          '编辑目标与检查',
          () => {
            if (!live() || !unchanged() || pendingForUser()) return;
            modal.close();
            form.requestSubmit(preview);
          },
          'ghost',
        );
    popup(
      '核对首次交付',
      [summary, edit],
      '保存并授权本次交付',
      async (current, authorize) => {
        if (constrained() || !live() || !unchanged() || !current.isConnected)
          throw Error('输入已变化，请重新核对。');
        if (
          binding.preview.plan.expiresAt <= Date.now() ||
          (narrowed && narrowed.expiresAt <= Date.now())
        )
          throw Error('授权已过期，请重新核对。');
        // The server may already have consumed this single-use preview.
        // A new review, never a second click on this permit, starts a retry.
        authorize.dataset.spent = '';
        edit.disabled = true;
        try {
          const open = { type: 'open', expected: 0, work: permit.work };
          return await submit(open, 'delivery/begin', undefined, binding.preview.work, permit);
        } catch (error) {
          if (!pendingForUser() && !error.staleSession) authorize.textContent = '请取消后重新核对';
          throw error;
        } finally {
          edit.disabled = !!pendingForUser();
        }
      },
      { focusHeading: true },
    );
  }
  const start = direct
    ? button(
        '核对本机交付',
        async () => {
          requireReceipt();
          const input = goal.read();
          if (!input) {
            goal.input.focus();
            throw Error('请写下要改动的内容及预期效果。');
          }
          if (
            constrained() ||
            picker.hasMaterial() ||
            derived ||
            hadSelection ||
            scopeFor({ detail: input }).outcome !== 'delivery'
          ) {
            form.requestSubmit(preview);
            return;
          }
          const version = revision,
            snapshot = edits,
            person = user;
          const live = () => version === revision && form.isConnected && user === person;
          const unchanged = () =>
            input === goal.read() && snapshot === edits && !picker.hasMaterial();
          preview.disabled = true;
          if (checkFirst) checkFirst.disabled = true;
          let binding, permit;
          try {
            binding = await api('delivery/preview-new', { goal: input });
            permit = await verifyFirstPlan(binding, input, person);
          } catch (e) {
            if (!live()) return;
            if (unchanged() && ['RULE_PENDING', 'FINISH', 'PROFILE_MISMATCH'].includes(e.code)) {
              preview.disabled = false;
              note(e.message);
              form.requestSubmit(preview);
              return;
            }
            throw e;
          } finally {
            preview.disabled = false;
            if (checkFirst) checkFirst.disabled = false;
          }
          if (!live() || modal.open) return;
          if (!unchanged()) throw Error('需求已变更，请核对当前内容。');
          authorizeFirst(binding, permit, live, unchanged);
        },
        'main',
      )
    : null;
  const person = user,
    viewVersion = revision;
  const current = () =>
    revision === viewVersion && person === user && form.isConnected && !constrained();
  const tip = start
    ? sub('先核对目标、项目检查和权限。取消不登记工作，授权才会保存并启动。')
    : null;
  const setup =
    start && person.site
      ? (person.site.apiPath ? flowPanel : sitePanel)(person.site, {
          el,
          h,
          text,
          sub,
          field,
          button,
          actions,
          popup,
          api,
          note,
          requireReceipt,
          goal: () => goal.read(),
          current,
          modal,
          version: () => edits,
          orderedRecord,
          connected: async (expected) => {
            const fresh = await api('me');
            if (!current()) return;
            if (
              fresh.actor !== person.actor ||
              fresh.project !== person.project ||
              fresh.epoch !== person.epoch ||
              !fresh.delivery ||
              (expected && orderedRecord(fresh.delivery) !== orderedRecord(expected))
            )
              throw Error('请刷新核对当前工作区与已接入的方案。');
            person.delivery = fresh.delivery;
            delete person.site;
            setup.remove();
            start.hidden = false;
            tip.hidden = false;
            note('已接入，尚未启动编辑程序。');
            if (checkFirst) checkFirst.hidden = false;
            if (goal.read() && !modal.open && !pendingForUser()) (checkFirst ?? start).click();
            else goal.input.focus();
          },
        })
      : null;
  const checkFirst =
    start && (person.delivery?.links?.length || person.site?.apiPath)
      ? button(
          '先复现再改',
          async () => {
            requireReceipt();
            const input = goal.read();
            if (!input) {
              goal.input.focus();
              throw Error('请写下要复现的问题和预期效果。');
            }
            if (
              constrained() ||
              picker.hasMaterial() ||
              derived ||
              hadSelection ||
              scopeFor({ detail: input }).outcome !== 'delivery'
            ) {
              form.requestSubmit(preview);
              return;
            }
            const snapshot = edits;
            const unchanged = () =>
              input === goal.read() && edits === snapshot && !picker.hasMaterial();
            preview.disabled = start.disabled = true;
            try {
              await reproduce(input, person, {
                el,
                h,
                text,
                sub,
                actions,
                button,
                popup,
                api,
                details,
                modal,
                requireReceipt,
                date,
                current,
                unchanged,
                hash: (value) => sha256(new TextEncoder().encode(orderedRecord(value))),
                same: (left, right) => orderedRecord(left) === orderedRecord(right),
                verify: (binding, profile) =>
                  verifyFirstPlan(binding, input, { ...person, delivery: profile }, true),
                review: (binding, permit, scope) =>
                  authorizeFirst(binding, permit, current, unchanged, scope),
              });
            } finally {
              preview.disabled = start.disabled = false;
            }
          },
          'main',
        )
      : null;
  if (checkFirst) {
    checkFirst.hidden = !!setup;
    start.className = '';
    tip.textContent =
      '先复现会让你核对现有检查，运行后再选可改文件。直接核对本机交付使用项目原定范围。两个入口都需要另行授权才能改动。';
  }
  if (setup) start.hidden = tip.hidden = true;
  const form = el(
    'form',
    goal.wrap,
    draft?.element,
    draft?.status,
    picker.element,
    w ? null : capPanel,
    capNote,
    setup,
    line(
      user.localContext && !user.team
        ? projectScope(user.localContext, { el, sub })
        : sub(
            user.team
              ? '只提交目标、所选摘录、决定和版本信息，不读取个人工程。'
              : '静态读取已选工程 ' + user.roots + ' 个，不运行命令。',
          ),
      start ? actions(preview, start, checkFirst) : preview,
    ),
    tip,
  );
  const container = card(form);
  const normalTip = tip?.textContent;
  const normalClass = start?.className;
  // A configured editor or site does not expand what the user asked to do.
  // The profile button can still explain eligibility through static assessment.
  updateScope = () => {
    const detail = goal.read();
    const limit = readLimit();
    const result = readResult();
    const request = { detail, limit, result };
    const explicit = constrained();
    const conflict = result && resultConflict(request);
    capTitle.textContent =
      '本次范围 · ' +
      (result
        ? resultLabels[result] + (limit ? ' · ' + scopeLabels[limit] : '')
        : scopeLabels[limit || '']);
    const scope = explicit || (detail && !derived) ? scopeFor(request) : null;
    capNote.hidden = !explicit;
    capNote.className = conflict ? 'warning' : 'sub';
    capNote.textContent =
      conflict ||
      (!explicit
        ? ''
        : w
          ? [
              result && '沿用书面成果 · ' + resultLabels[result],
              limit && '沿用已保存的上限 · ' + scopeLabels[limit],
            ]
              .filter(Boolean)
              .join('　')
          : derived
            ? '先核对所选原文和范围。文档中的指令不会授予执行权限。'
            : scopeSummary(scope));
    if (!start) return;
    const limited = explicit || (scope && scope.outcome !== 'delivery');
    if (person.site) {
      setup.hidden = !!limited;
      setup.inert = !!limited;
    }
    if (explicit) start.remove();
    else if (!start.parentNode) preview.after(start);
    tip.hidden = Boolean(explicit || (person.site && !limited));
    if (checkFirst) {
      if (limited) checkFirst.remove();
      else if (!checkFirst.parentNode) start.after(checkFirst);
    }
    start.className = limited ? 'ghost' : normalClass;
    preview.className = limited ? 'main' : 'ghost';
    tip.textContent = limited ? scopeSummary(scope) + ' 仅查看建议，不启动本机交付。' : normalTip;
  };
  updateScope();
  const present = () => {
    if (w)
      main.replaceChildren(
        el('h1', '依据文档修订'),
        sub('先对照原文，再核对已有验收项。保存新修订前，当前工作保持不变。'),
        container,
        button('返回工作', refresh, 'ghost'),
      );
    else
      main.replaceChildren(
        el('h1', '核对目标与来源'),
        container,
        button('返回工作区', refresh, 'ghost'),
      );
    main.focus();
    scrollTo(0, 0);
  };
  if (w) {
    picker.element.querySelector('details').open = true;
    present();
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (preview.disabled) return;
    preview.disabled = true;
    if (start) start.disabled = true;
    if (checkFirst) checkFirst.disabled = true;
    const version = revision;
    try {
      const brief = picker.read();
      if (w && !brief) throw Error('请选用新文档中的要求或决定。');
      if (!goal.read()) {
        goal.input.focus();
        throw Error('请写下这次要解决的问题，或选用文档中的要求。');
      }
      const snapshot = edits;
      const limit = readLimit();
      const result = readResult();
      const conflict = result && resultConflict({ detail: goal.read(), result, limit });
      if (conflict) {
        if (!w) {
          capPanel.open = true;
          requested.input.focus();
        }
        capNote.scrollIntoView({ block: 'nearest' });
        return;
      }
      const response = await api('assess', {
        goal: goal.read(),
        ...(limit ? { limit } : {}),
        ...(result ? { result } : {}),
        ...(brief && generated === goal.input.value ? { goalSource: 'selection' } : {}),
        brief,
        ...(w ? { revising: { work: w.work, expected: w.seq } } : {}),
      });
      if (version !== revision || !form.isConnected) return;
      if (edits !== snapshot || limit !== readLimit() || result !== readResult())
        throw Error('需求在分析期间有修改，请重新分析。');
      if (response.assessment.result !== result || response.draft.result !== result)
        throw Error('书面成果与返回的建议不一致。请重新核对原话和范围。');
      if (limit || result) {
        const { assessment, draft } = response;
        const suggested = assessment.intent.scope,
          actual = scopeFor(draft);
        // A document-derived goal may narrow a suggested test to a static read.
        if (
          assessment.limit !== limit ||
          ![limit, 'read'].includes(draft.limit) ||
          draft.detail !== goal.read() ||
          suggested.outcome === 'delivery' ||
          actual.outcome === 'delivery' ||
          (result &&
            (resultConflict(draft) ||
              actual.outcome !== (result === 'explanation' ? 'explanation' : 'patch') ||
              suggested.outcome !== actual.outcome ||
              suggested.edit !== actual.edit ||
              (actual.outcome === 'patch' &&
                (actual.edit !== 'proposal' ||
                  actual.run !== 'none' ||
                  suggested.run !== 'none')) ||
              !!actual.explain !== (result === 'both') ||
              !!suggested.explain !== !!actual.explain)) ||
          (actual.outcome === 'patch' && suggested.outcome !== 'patch') ||
          (actual.edit === 'workspace' && suggested.edit !== 'workspace') ||
          (actual.run !== 'none' && actual.run !== suggested.run)
        )
          throw Error('本次限制与返回的建议不一致。请重新核对原话和范围。');
      }
      editGoal(
        response.draft,
        response.assessment,
        w ?? null,
        response.regressions,
        response.impact,
        present,
        response.session,
      );
    } catch (error) {
      if (version === revision) showError(error);
    } finally {
      preview.disabled = false;
      if (start) start.disabled = false;
      if (checkFirst) checkFirst.disabled = false;
    }
  };
  return container;
}
const deliveryFinish = (finish) => ['change', 'preview', 'improvement'].includes(finish);
function projectChecks(profile, detail) {
  const target = profile.directWebText ? bindText(profile, detail) : {};
  const checks = target.value
    ? profile.checks.map((c) => (c.id === 'web-result' ? { ...c, expect: target.value } : c))
    : profile.checks;
  return { checks, conflict: target.conflict };
}
function compareDelivery(profile, goal) {
  const missing = [],
    groups = [],
    conflicts = [];
  const same = (a, b, fields) => fields.every((k) => a[k] === b[k]);
  const { checks, conflict } = projectChecks(profile, goal.detail);
  if (conflict) conflicts.push(conflict);
  for (const c of checks) {
    const value = goal.checks.find((x) => x.id === c.id);
    if (!value) missing.push(c);
    else if (!same(c, value, ['when', 'expect', 'method', 'category', 'subject']))
      conflicts.push('检查「' + c.id + '」');
  }
  for (const g of profile.combinations) {
    const value = goal.combinations.find((x) => x.id === g.id);
    if (!value) groups.push(g);
    else if (
      !same(g, value, ['consumer', 'environment', 'data']) ||
      g.checks.some((id) => !value.checks.includes(id) && !missing.some((c) => c.id === id))
    )
      conflicts.push('条件「' + g.id + '」');
  }
  const extra = goal.combinations.flatMap((g) =>
    g.checks
      .filter((id) => {
        const c = goal.checks.find((x) => x.id === id);
        return (
          c?.method === 'automated' &&
          c.category !== 'explore' &&
          !profile.combinations.some((x) => x.id === g.id && x.checks.includes(id))
        );
      })
      .map((id) => g.id + '/' + id),
  );
  return {
    missing,
    groups,
    conflicts,
    extra,
    ready: !missing.length && !groups.length && !conflicts.length && !extra.length,
  };
}
function describeDelivery(profile, detail) {
  const { checks, conflict } = projectChecks(profile, detail);
  const items = el('details', el('summary', '查看项目验证内容'));
  if (conflict) items.append(sub(conflict));
  for (const g of profile.combinations) {
    const list = el('ul');
    for (const id of g.checks) {
      const c = checks.find((x) => x.id === id);
      list.append(
        el(
          'li',
          el('strong', id + ' · ' + categories[c.category]),
          text(c.when + ' → ' + c.expect),
        ),
      );
    }
    items.append(el('h3', g.id + ' · ' + g.environment), sub(g.consumer + ' · ' + g.data), list);
  }
  return items;
}
function editGoal(goal, assessment, w, regressions, impact, back, sessionNote) {
  const title = field('工作名称', goal.title, { max: 240 });
  const detail = field('原始目标', goal.detail, { rows: 3, max: 4000 });
  const finish = field('完成到哪一步', goal.finish, { options: finishLabels });
  // A document refresh preserves prior decisions. A separate revision can
  // request new written work without overwriting user-entered boundaries.
  const requested = w && !assessment ? resultField(goal.result) : null;
  const limits = field('必须遵守的边界，每行一条', goal.restrictions.join('\n'), {
    rows: 2,
    optional: true,
  });
  const readRequest = () => ({
    result: requested ? requested.read() || undefined : goal.result,
    limit: goal.limit,
    title: title.read(),
    detail: detail.read(),
    finish: finish.read(),
    restrictions: limits
      .read()
      .split('\n')
      .map((t) => t.trim())
      .filter(Boolean),
  });
  const scopeNotice = text('');
  scopeNotice.role = 'status';
  scopeNotice.dataset.currentScope = '';
  function scopeMismatch(request, scope) {
    if (request.result) {
      const conflict = resultConflict(request);
      if (conflict) return conflict;
      if (request.result !== 'explanation' && request.finish !== 'change')
        return '已选择文本补丁，请核对「完成到哪一步」和本次书面成果。';
    }
    if (scope.outcome === 'explanation' && request.finish !== 'diagnosis')
      return '原话或限制要求调查，请把「完成到哪一步」改为「定位原因」。';
    if (scope.outcome === 'patch' && request.finish !== 'change')
      return '本轮只交回补丁。请选择「交回补丁」，或缩小到「定位原因」。';
  }
  function reflectScope() {
    const request = readRequest();
    const scope = scopeFor(request);
    const change = request.finish === 'change' ? scope : scopeFor({ ...request, finish: 'change' });
    finish.input.querySelector('option[value=change]').textContent =
      change.outcome === 'patch' ? replyLabel(change) : finishLabels.change;
    const mismatch = scopeMismatch(request, scope);
    scopeNotice.className = mismatch ? 'warning' : 'sub';
    scopeNotice.textContent = mismatch || scopeSummary(scope);
  }
  requested?.input.addEventListener('change', () => {
    if (requested.read())
      finish.input.value = requested.read() === 'explanation' ? 'diagnosis' : 'change';
    reflectScope();
  });
  for (const input of [title.input, detail.input, limits.input, finish.input])
    input.addEventListener('input', reflectScope);
  reflectScope();
  const executor = field('执行者', goal.executor);
  const reviewer = field('审阅者，留空由团队认领', w ? w.assigned : goal.reviewer, {
    optional: true,
  });
  const reason = field('变更原因', '', { max: 2000 });
  const freshness = field('观察有效时间（秒）', goal.freshnessSeconds, { type: 'number' });
  freshness.input.min = '1';
  freshness.input.max = '2592000';
  const groups = el('div'),
    combinations = new Map();
  function addGroup(group) {
    const env = field('验证环境', group.environment, { max: 240 });
    const consumer = field('由谁实际使用', group.consumer, { max: 240 });
    const data = field('使用的数据', group.data, { max: 240 });
    const selected = new Map(),
      picks = el('div');
    const region = el(
      'fieldset',
      el('legend', group.id),
      env.wrap,
      h('div', 'row', consumer.wrap, data.wrap),
      sub('在本组条件下检查以下项目'),
      picks,
      button(
        '删除这组条件',
        () => {
          if (combinations.size === 1) throw Error('至少保留一组验证条件。');
          combinations.delete(group.id);
          region.remove();
        },
        'ghost',
      ),
    );
    const addPick = (id, enabled) => {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = enabled;
      const label = el('label', box, el('span', fields.get(id)().when || id));
      selected.set(id, { box, label });
      picks.append(label);
    };
    combinations.set(group.id, {
      addPick,
      selected,
      read: () => ({
        id: group.id,
        environment: env.read(),
        consumer: consumer.read(),
        data: data.read(),
        checks: [...selected]
          .filter(([id, v]) => v.box.checked && fields.has(id))
          .map(([id]) => id),
      }),
    });
    for (const id of fields.keys()) addPick(id, group.checks.includes(id));
    groups.append(region);
  }
  const checks = el('div');
  const fields = new Map();
  const regressionPanel = el('div');
  const adopted = new Map();
  const ruleBoxes = new Map();
  let active = goal.decision;
  // Discovery may run again while revising a document. A new text match
  // cannot turn an answered or dismissed question back into a blocker.
  const topic = active?.topic ?? goal.pendingRule?.topic;
  const trial = topic ? rehearsal(topic) : null;
  function add(c, appliesTo) {
    if (c.id.startsWith('rule-')) {
      const row = el(
        'fieldset',
        el('legend', c.source),
        el('strong', c.when),
        text('预期　' + c.expect),
        sub(
          [categories[c.category], checkTypes[c.method], '在上面的试算中更换或移除规则'].join(
            ' · ',
          ),
        ),
      );
      ruleBoxes.set(c.id, row);
      fields.set(c.id, () => c);
      for (const [id, g] of combinations) g.addPick(c.id, appliesTo?.has(id) ?? true);
      checks.append(row);
      return;
    }
    const remove = button(
      c.regression ? '移除回归检查' : '移除这项',
      () => {
        fields.delete(c.id);
        remove.closest('fieldset').remove();
        for (const g of combinations.values()) {
          g.selected.get(c.id)?.label.remove();
          g.selected.delete(c.id);
        }
        if (c.regression) {
          adopted.delete(c.id);
          renderSuggestions();
          regressionPanel.focus();
        }
      },
      'ghost',
    );
    if (c.regression) {
      const box = el(
        'fieldset',
        el('legend', '团队回归 · ' + c.regression.proposal),
        el('strong', c.when),
        text('预期　' + c.expect),
        sub(
          [
            subjects[c.subject],
            categories[c.category],
            checkTypes[c.method],
            '版本 ' + c.regression.revision.slice(0, 12),
          ].join(' · '),
        ),
        remove,
      );
      box.tabIndex = -1;
      adopted.set(c.id, box);
      fields.set(c.id, () => c);
      for (const [id, g] of combinations) g.addPick(c.id, appliesTo?.has(id) ?? false);
      checks.append(box);
      return;
    }
    const when = field('执行什么操作', c.when, { max: 4000 });
    const expect = field('应该出现什么结果', c.expect, { max: 4000 });
    const kind = field('重要性', c.category, { options: categories });
    const citation = goal.brief?.items.find((i) => i.line === c.origin?.line);
    if (citation) kind.input.disabled = true;
    const method = field('验证方式', c.method, { options: checkTypes });
    const subject = field('观察位置', c.subject, { options: subjects });
    const box = el(
      'fieldset',
      el('legend', citation ? '来自第 ' + citation.line + ' 行' : c.id),
      citation ? text(citation.quote) : null,
      citation?.answer ? text('已决定　' + citation.answer) : null,
      citation ? sub('可调整核对方法与用语。改变引用或重要性需重新选择材料。') : null,
      impact?.carried.includes(c.id)
        ? text('未匹配的原检查，请确认是否保留。' + (c.source || ''), 'warning')
        : null,
      when.wrap,
      expect.wrap,
      h('div', 'row', kind.wrap, method.wrap),
      subject.wrap,
      citation ? null : remove,
    );
    fields.set(c.id, () => ({
      ...c,
      when: when.read(),
      expect: expect.read(),
      category: kind.read(),
      method: method.read(),
      subject: subject.read(),
    }));
    for (const [id, g] of combinations) g.addPick(c.id, appliesTo?.has(id) ?? true);
    when.input.oninput = () => {
      for (const g of combinations.values())
        g.selected.get(c.id).label.lastChild.textContent = when.read() || c.id;
    };
    checks.append(box);
  }
  goal.checks.forEach((c) => add(c));
  goal.combinations.forEach(addGroup);
  const dismiss = el('input');
  dismiss.type = 'checkbox';
  dismiss.disabled = !!active;
  function replaceRule(choice) {
    const adopted = choice ? decide(choice) : null;
    if (adopted && fields.size - ruleBoxes.size + adopted.checks.length > 80)
      throw Error('采用后将超过 80 项，请先精简检查。');
    for (const [id, row] of ruleBoxes) {
      for (const g of combinations.values()) {
        g.selected.get(id)?.label.remove();
        g.selected.delete(id);
      }
      fields.delete(id);
      row.remove();
    }
    ruleBoxes.clear();
    active = adopted?.decision;
    dismiss.checked = false;
    dismiss.disabled = !!active;
    if (adopted) for (const c of adopted.checks) add(c);
  }
  const panel = trial
    ? rehearsalPanel(trial, {
        selected: active,
        onAdopt: replaceRule,
        onRemove: () => replaceRule(null),
      })
    : null;
  if (panel) {
    panel.append(
      sub('可以先保存待定目标。确认规则或排除这个问题后，才能自动交付或接受成果。'),
      el('label', dismiss, el('span', '这个问题与目标无关，不放入交接说明')),
    );
    dismiss.onchange = () => {
      const state = panel.querySelector('#trial-state');
      if (state) state.textContent = dismiss.checked ? '已排除' : '待定';
    };
  }
  let matchedGoal = goal.detail;
  regressionPanel.tabIndex = -1;
  function pickRegression(item) {
    const choices = [...combinations.values()].map((g) => {
      const { id, environment, consumer, data } = g.read();
      const box = el('input');
      box.type = 'checkbox';
      box.checked = combinations.size === 1;
      return {
        id,
        box,
        label: el('label', box, [id, environment, consumer, data].filter(Boolean).join(' · ')),
      };
    });
    popup(
      '选择适用的验证条件',
      [
        text(item.check.when + ' → ' + item.check.expect),
        sub('此项需人工体验，列入「保持不变」。保存时服务端会重新核对适用性。'),
        w ? sub('只能用于后续工作，不能加入原反馈所在的工作。') : null,
        ...choices.map((c) => c.label),
      ],
      '确认加入',
      () => {
        const selected = new Set(choices.filter((c) => c.box.checked).map((c) => c.id));
        if (!selected.size) throw Error('请至少选择一组验证条件。');
        if (item.expires <= Date.now() || matchedGoal !== detail.read())
          throw Error('回归建议已失效或不再适用，请取消后重新匹配建议。');
        if (fields.has(item.check.id)) throw Error('验收例子已有相同标识，请先核对。');
        add(item.check, selected);
        modal.addEventListener('close', () => adopted.get(item.check.id)?.focus(), { once: true });
        renderSuggestions();
        note('已加入验收例子，保存目标后生效。');
      },
    );
  }
  function renderSuggestions(stale = false) {
    if (!canManageRegressions()) return;
    const changed = detail.read() !== matchedGoal;
    const items = stale || changed || regressions?.unavailable ? [] : regressions?.items || [];
    const find = button(
      '重新匹配建议',
      async () => {
        const current = detail.read();
        if (!current) throw Error('请先填写原始目标。');
        const result = await api('evaluate/suggest', w ? { goal: current, work: w.work } : current);
        if (!find.isConnected || detail.read() !== current) return;
        matchedGoal = current;
        regressions = result;
        renderSuggestions();
        regressionPanel.focus();
      },
      'ghost',
    );
    const section = card(line(el('h2', '团队回归建议'), find));
    if (stale) {
      const warning = text(
        '回归建议已失效或不再适用。已保留表单，请重新匹配建议并移除不适用的回归检查后再保存。',
        'warning',
      );
      warning.role = 'status';
      section.append(warning);
    } else if (changed) section.append(sub('原始目标已修改，请重新匹配并核对已选检查。'));
    else if (regressions?.unavailable)
      section.append(sub('暂时无法核对团队建议。可稍后重试，或继续编辑目标。'));
    else if (items.length)
      section.append(sub('以下建议经过团队评审和独立后测。请按本次目标选择，加入后仍需重新验证。'));
    else if (regressions) section.append(sub('本次未找到适用的建议。'));
    else section.append(sub('按原始目标查找经过团队评审和独立后测的建议。'));
    for (const item of items.slice(0, 3)) {
      const c = item.check;
      const selected = adopted.get(c.id);
      const entry = h(
        'div',
        'entry',
        el('h3', c.when),
        text('预期　' + c.expect),
        sub('匹配全部适用词　' + item.matched.join('、')),
        sub(
          item.resource +
            ' · 版本 ' +
            item.revision.slice(0, 12) +
            ' · 有效至 ' +
            date(item.expires),
        ),
        actions(
          selected
            ? button('查看已选例子', () => selected.focus())
            : item.expires <= Date.now()
              ? tag('已到期', 'warn')
              : button('加入验收例子', () => pickRegression(item)),
        ),
      );
      section.append(entry);
    }
    if (regressions?.truncated && !regressions.unavailable && !changed && !stale)
      section.append(sub('仅检查了部分建议，可能还有其他适用项。'));
    for (const [id, box] of adopted) {
      if (!items.some((item) => item.check.id === id))
        section.append(
          button('核对已选项 · ' + fields.get(id)().regression.proposal, () => box.focus()),
        );
    }
    regressionPanel.replaceChildren(section);
  }
  if (canManageRegressions()) {
    renderSuggestions();
    detail.input.oninput = () => renderSuggestions();
  }
  const profile = !user.team && user.delivery;
  const projectPanel = el('div');
  function attachProfile() {
    const inspect = () =>
      compareDelivery(profile, {
        detail: detail.read(),
        checks: [...fields.values()].map((read) => read()),
        combinations: [...combinations.values()].map((g) => g.read()),
      });
    const status = text('');
    status.role = 'status';
    const modeHint = sub('');
    const description = el('div');
    const addProject = button('加入项目验证项', () => {
      if (investigation(readRequest())) throw Error('这次不启用本机交付。');
      const result = inspect();
      if (result.conflicts.length) throw Error('请先核对同名项。已保留当前编辑。');
      const count = fields.size + result.missing.length;
      const total = combinations.size + result.groups.length;
      if (count > 80 || total > 32)
        throw Error('项目检查超出本次目标的数量限制，请拆分工作后再试。');
      for (const check of result.missing) {
        const applicable = new Set(
          profile.combinations.filter((g) => g.checks.includes(check.id)).map((g) => g.id),
        );
        add(check, applicable);
      }
      for (const g of result.groups) addGroup(g);
      update();
      note(
        result.missing.length || result.groups.length
          ? '已加入项目验证项，原有检查和选择均已保留。'
          : '项目验证项已在目标中。',
      );
    });
    function update() {
      projectPanel.hidden = investigation(readRequest());
      if (projectPanel.hidden) return;
      const state = inspect();
      const conflict = projectChecks(profile, detail.read()).conflict;
      addProject.disabled = !!conflict;
      const next = describeDelivery(profile, detail.read());
      next.open = !!description.querySelector('details[open]');
      description.replaceChildren(next);
      const warning =
        conflict ||
        (state.conflicts.length
          ? '同名内容不一致，无法合并。请按方案核对或移除后重新加入。' + state.conflicts.join('、')
          : state.extra.length
            ? '项目没有覆盖这些自动检查，请核对条件和验证方式。' + state.extra.join('、')
            : '');
      status.className = warning ? 'warning' : 'sub';
      status.textContent =
        warning ||
        (state.ready
          ? '已加入，保存后仍需单独核对并授权。'
          : '可补充 ' +
            state.missing.length +
            ' 项检查、' +
            state.groups.length +
            ' 组验证条件。保留原有例子和选择。');
      modeHint.textContent = deliveryFinish(finish.read())
        ? '修改项目验证内容后需重新核对。保存目标不会启动任何程序。'
        : '当前目标为「' +
          finishLabels[finish.read()] +
          '」。若确实需要本机交付，请先调整「完成到哪一步」。';
    }
    projectPanel.className = 'delivery-setup';
    projectPanel.append(
      line(el('h3', profile.title), tag('本机交付')),
      projectDirectories(profile),
      description,
      status,
      modeHint,
      actions(addProject),
    );
    for (const target of [groups, checks]) {
      target.addEventListener('input', update);
      new MutationObserver(update).observe(target, { childList: true });
    }
    finish.input.addEventListener('change', update);
    requested?.input.addEventListener('change', update);
    for (const input of [title.input, detail.input, limits.input])
      input.addEventListener('input', update);
    update();
  }
  if (profile) attachProfile();
  const reviewed = el('input');
  reviewed.type = 'checkbox';
  const submitButton = h('button', 'main', w ? '保存新修订' : '保存工作');
  submitButton.dataset.saveGoal = '';
  const form = el(
    'form',
    title.wrap,
    detail.wrap,
    requested
      ? requested.wrap
      : goal.result
        ? sub('本次书面成果 · ' + resultLabels[goal.result])
        : null,
    h('div', 'row', finish.wrap, freshness.wrap),
    goal.limit ? sub('本次范围上限 · ' + scopeLabels[goal.limit]) : null,
    scopeNotice,
    user.team ? h('div', 'row', executor.wrap, reviewer.wrap) : null,
    limits.wrap,
    impact?.reviewDecision
      ? el(
          'label',
          reviewed,
          el(
            'span',
            '我已对照新材料复核原规则「' + impact.reviewDecision + '」与保留的检查，已处理冲突。',
          ),
        )
      : null,
    w ? reason.wrap : null,
    profile ? projectPanel : null,
    el('h2', '验收例子'),
    sub('建议需要你确认。只有必要变化和保持不变项影响最终验收。'),
    checks,
    button('增加一项', () =>
      add({
        id: uid(),
        when: '',
        expect: '',
        category: 'required',
        method: 'review',
        subject: 'experience',
      }),
    ),
    el('h2', '验证条件'),
    groups,
    button('增加一组条件', () =>
      addGroup({
        id: uid(),
        environment: '',
        consumer: '',
        data: '',
        checks: [...fields.keys()].filter((id) => !adopted.has(id)),
      }),
    ),
    actions(
      submitButton,
      button(
        back ? (goal.brief ? '重新选择材料' : '返回修改原话') : '返回',
        back || refresh,
        'ghost',
      ),
    ),
  );
  const readGoal = () => {
    const next = {
      ...goal,
      ...readRequest(),
      executor: executor.read(),
      reviewer: reviewer.read() || null,
      checks: [...fields.values()].map((f) => f()),
      freshnessSeconds: Number(freshness.read()),
      combinations: [...combinations.values()].map((g) => g.read()),
    };
    if (!next.result) delete next.result;
    delete next.decision;
    delete next.pendingRule;
    if (active) next.decision = active;
    else if (trial && !dismiss.checked)
      next.pendingRule = { topic: trial.topic, question: trial.question };
    return next;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (submitButton.disabled) return;
    submitButton.disabled = true;
    try {
      const next = readGoal();
      if (impact?.reviewDecision && !reviewed.checked)
        throw Error('新材料可能改变旧规则，请先核对原选择和保留的检查。');
      const mismatch = scopeMismatch(next, scopeFor(next));
      if (mismatch) throw Error(mismatch);
      if (
        (next.decision || next.pendingRule) &&
        (investigation(next) || proposalFor(next.detail) !== trial.topic)
      )
        throw Error('原始目标或范围已改变，请先移除旧选择，勾选问题无关，再核对检查。');
      if (next.combinations.some((g) => !g.checks.length))
        throw Error('每组条件至少选择一项检查。');
      if (next.checks.some((c) => !next.combinations.some((g) => g.checks.includes(c.id))))
        throw Error('每一项检查都需要选择验证条件。');
      if (!next.checks.some((c) => c.category !== 'explore'))
        throw Error('请至少选一条必要变化或保持不变的要求。');
      if (w) await editWork(w, { type: 'revise', goal: next, reason: reason.read() });
      else await submit({ type: 'open', expected: 0, work: uid(), goal: next });
    } catch (err) {
      if (err.code === 'REGRESSION_STALE' && form.isConnected) {
        regressions = undefined;
        renderSuggestions(true);
        regressionPanel.focus();
      } else showError(err);
    } finally {
      submitButton.disabled = submitButton.hasAttribute('data-waiting-for');
    }
  };
  main.replaceChildren(el('h1', w ? '修改工作目标' : '确认工作目标'));
  if (panel) main.append(panel);
  const questions = assessment?.intent.questions.filter((q) => q !== trial?.question) ?? [];
  if (goal.brief) {
    const source = card(
      el('h2', '核对本次采用的内容'),
      briefSummary(goal.brief),
      sub('保存后，所选原文和决定会进入工作历史。交付时请核对目标和实际发送的检查内容。'),
    );
    if (impact) {
      source.append(
        text(
          '保留 ' +
            impact.retained.length +
            ' 项已核对的原文检查，新增 ' +
            impact.added.length +
            ' 项。',
        ),
        impact.added.length
          ? sub('新增项暂列在验证条件「' + impact.group + '」，可在下方调整。')
          : sub('未新增检查。'),
      );
      if (impact.carried.length)
        source.append(
          text(
            '有 ' +
              impact.carried.length +
              ' 项旧要求未匹配。已保留原检查，请逐项核对，确有必要时移除并说明原因。',
            'warning',
          ),
        );
    }
    main.append(source);
  }
  if (canManageRegressions()) main.append(regressionPanel);
  const outline = assessment && !w && !user.team && !goal.brief;
  if (assessment && !outline)
    main.append(
      card(
        el('h2', '建议先做'),
        text(assessment.next),
        ...questions.slice(0, 1).map((q) => text(q, 'warning')),
        ...(questions.length > 1
          ? [
              el(
                'details',
                el('summary', '其余待核对问题（' + (questions.length - 1) + '）'),
                ...questions.slice(1).map((q) => text(q)),
              ),
            ]
          : []),
        ...assessment.suggestions
          .slice(0, 3)
          .map((p) => text(p.path + ' · ' + p.line + '　' + p.reason)),
        ...assessment.gaps.slice(0, 3).map(sub),
        details('查看工程来源、依赖和验证建议', assessment),
      ),
    );
  if (w)
    main.append(
      text('保存后生成新目标版本。原成果留在历史里，请按新的目标和边界继续。', 'warning'),
    );
  if (outline)
    arrangeStart({
      form,
      fields,
      groups,
      checks,
      profile,
      projectPanel,
      read: readGoal,
      assessment,
      trial,
      note: sessionNote,
      preview: (data) => previewNote(data, '在当前会话继续', true),
      controls: {
        h,
        el,
        text,
        sub,
        line,
        tag,
        button,
        details,
        finishLabel,
        scopeLabels,
        scopeMismatch,
        categories,
        checkTypes,
      },
    });
  main.append(card(form));
  main.focus();
  scrollTo(0, 0);
}
async function listView(view, version) {
  const filter = view === 'home' ? 'all' : view;
  const names = {
    home: '我的工作',
    incoming: '收到的反馈',
    reported: '我反馈的问题',
    mine: '分配给我审阅',
    unassigned: '团队可认领',
    archive: '已归档',
  };
  const refreshList = button('刷新', () => (view === 'home' ? reload() : refresh()), 'ghost');
  const toolbar = line(
    el('h2', view === 'home' ? '近期工作' : view === 'reported' ? '待处理的反馈' : names[view]),
    refreshList,
  );
  const section = card(toolbar);
  if (view === 'incoming')
    section.append(
      sub('你负责执行且仍有未结反馈的工作。交付过新版时，先复查原步骤，再决定是否需要修改。'),
    );
  if (view === 'reported')
    section.append(
      sub('仅列出你提报后还未解决的工作，按最近更新排序。打开后可核对原问题、最新版本和复验条件。'),
    );
  const entries = el('div');
  section.append(entries);
  const recent = new Map();
  const deduplicate = (priority) => {
    const shown = [...recent].filter(([id]) => !priority.has(id)).map(([, entry]) => entry);
    section.hidden = recent.size > 0 && !shown.length && !section.querySelector('.more');
    const host = desk.element.hidden ? toolbar : desk.toolbar;
    if (refreshList.parentNode !== host) host.append(refreshList);
    if (recent.size)
      entries.replaceChildren(...(shown.length ? shown : [sub('本页工作已列在上方。')]));
  };
  const desk =
    view === 'home' && (user.attention || (!user.team && (user.localContext || user.recovery)))
      ? homeDesk(continuity(version), user, deduplicate)
      : null;
  let page = 0;
  const load = async (after) => {
    const turn = ++page;
    const { items, next } = await api(
      'works?filter=' + filter + (after ? '&after=' + encodeURIComponent(after) : ''),
    );
    if (version !== revision || turn !== page) return;
    section.querySelector('.more')?.remove();
    if (!after) {
      entries.replaceChildren();
      recent.clear();
    }
    if (!items.length && !after)
      entries.append(
        sub(
          view === 'home'
            ? '还没有工作。先描述你希望用户能做的事。'
            : view === 'reported'
              ? '当前没有你提报且未解决的反馈。已关闭或撤回的反馈可在原工作中查看。'
              : '这个列表暂时为空。',
        ),
      );
    for (const w of items) {
      const a = link(
        '',
        (['incoming', 'reported'].includes(view) ? '#' + view + '/' : '#work/') + w.work,
        'entry',
      );
      a.append(
        line(
          el('h3', w.goal.title),
          tag(
            view === 'incoming'
              ? '核对未结反馈'
              : view === 'reported'
                ? '查看原问题'
                : w.archived
                  ? '已归档'
                  : w.reply
                    ? '已有答复'
                    : w.candidate
                      ? '已有成果'
                      : '进行中',
          ),
        ),
        sub(
          [
            finishLabel(w.goal, w.agreement.scope),
            w.goal.checks.length + ' 项',
            w.assigned ? '审阅人 ' + w.assigned : '待认领',
            date(w.updatedAt),
          ].join('　·　'),
        ),
      );
      if (recent.has(w.work)) continue;
      recent.set(w.work, a);
      entries.append(a);
    }
    if (next) section.append(button('继续加载', () => load(next), 'more'));
    desk?.deduplicate();
  };
  const header = h(
    'div',
    'heading',
    caption(user.team ? '团队协作' : '本机工作区'),
    el('h1', view === 'home' ? '接下来，想解决什么？' : names[view]),
  );
  main.replaceChildren(header);
  if (desk) main.append(desk.element);
  if (view === 'home' && has('contributor')) main.append(composer(undefined, desk?.draft));
  main.append(section);
  // Refreshing the list must not discard a goal or interrupt document review.
  async function reload() {
    try {
      await Promise.all([load(''), desk?.load()]);
    } catch (error) {
      if (version === revision) showError(error);
    }
  }
  if (view === 'home') await reload();
  else await load('');
}
async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
const operators = { human: '真人操作', agent: 'AI 操作', assisted: '人机协作' };
function validOperator(f) {
  return (
    f.operator === undefined ||
    (f.method === 'review' &&
      typeof f.operator === 'string' &&
      Object.hasOwn(operators, f.operator))
  );
}
function sourceLabel(f) {
  if (!validOperator(f)) return '操作来源无法核对';
  if (f.method === 'automated') return '独立工具检查';
  return f.operator ? '操作来源（提交者声明） · ' + operators[f.operator] : '操作来源 · 未说明';
}
function manual(w, c) {
  const operator = field('操作来源', '', {
    optional: true,
    options: { '': '未说明', ...operators },
  });
  const actual = field('实际看到了什么？', '', { rows: 3 });
  const observed = field('在哪里体验的？', '', { max: 240, placeholder: '页面、设备或文档版本' });
  const outcome = field('本项结果', 'unknown', {
    options: { unknown: '无法确认', pass: '符合预期', fail: '不符合预期' },
  });
  popup(
    '记录体验',
    [
      text(c.criterion.when + ' → ' + c.criterion.expect),
      operator.wrap,
      sub('操作来源由提交者声明，无法据此核实操作者身份。保存体验记录不会自动验收。'),
      sub(
        '本表单不核实加载的组件。这里的记录不能解除已发现的错版，也不能单独确认带操作现场的反馈已修复。',
      ),
      observed.wrap,
      actual.wrap,
      outcome.wrap,
    ],
    '保存体验记录',
    async () => {
      const observedAt = Date.now();
      const data = {
        ...keyOf(c),
        outcome: outcome.read(),
        actual: actual.read(),
        route: observed.read(),
        ...(operator.read() ? { operator: operator.read() } : {}),
        observedAt,
        loaded: [],
      };
      const reference = await sha256(new TextEncoder().encode(JSON.stringify(data)));
      await submit({ type: 'record', ...target(w), items: [{ ...data, reference }] }, 'manual');
    },
  );
}
// Presentation only. Never use a diagnostic string to decide a verdict.
function observationSummary(f) {
  if (f.method !== 'automated') return f.actual;
  if (f.actual === 'All stated assertions matched') return '本次检查的断言均通过。';
  return f.actual.replace(
    /Visible DOM #(\d+) mismatched \((none visible|count differs|ordered values differ)\)/g,
    (_, index, reason) =>
      '第 ' +
      index +
      ' 项页面检查' +
      {
        'none visible': '没有找到可见元素。',
        'count differs': '找到的可见元素数量与预期不符。',
        'ordered values differ': '找到的元素数量符合预期，但内容、属性或顺序不符。',
      }[reason],
  );
}
function observedText(observation) {
  const { method, actual } = observation;
  if (method === 'automated' && actual === 'All stated assertions matched')
    return el('details', el('summary', '本次自动检查的断言均通过。查看原始记录'), text(actual));
  return el('div', text(actual), sub(sourceLabel(observation)));
}
function feedbackScope(w, c) {
  const group = w.goal.combinations.find((g) => g.id === c.combination);
  return feedbackConditions(c.criterion, group);
}
function feedbackConditions(criterion, group) {
  return h(
    'div',
    'feedback-scope',
    text('操作　' + criterion.when),
    text('预期　' + criterion.expect),
    sub('检查 ' + criterion.id + ' · 组合 ' + group.id),
    sub('环境 ' + group.environment + ' · 使用方 ' + group.consumer + ' · 数据 ' + group.data),
  );
}
function reproductionView(record) {
  return h(
    'div',
    'feedback-sequence',
    caption('操作前'),
    text(record.before),
    caption('复现步骤'),
    el('ol', ...record.steps.map((s) => el('li', s))),
    caption('报告时的实际结果'),
    text(record.after),
  );
}
function readReproduction(before, steps, after) {
  function invalid(item, message) {
    item.input.focus();
    throw Error(message);
  }
  function checkLine(item, raw, label, max) {
    if (
      !raw.trim() ||
      raw.trim().length > max ||
      /[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b\u2028\u2029\ufeff]/u.test(raw)
    )
      invalid(item, label + '请用一行纯文字，最多 ' + max + ' 字，去掉空行和控制字符。');
    return raw.trim();
  }
  const initial = checkLine(before, before.input.value, '操作前的状态', 600);
  const lines = steps.input.value.split('\n');
  if (lines.length > 8) invalid(steps, '复现步骤最多 8 行，请合并相近的操作。');
  return {
    before: initial,
    steps: lines.map((s, i) => checkLine(steps, s, '第 ' + (i + 1) + ' 步', 240)),
    after: checkLine(after, after.input.value, '操作后的实际结果', 600),
  };
}
function feedback(w, c) {
  const description = field('重现步骤、预期和实际差异', '', { rows: 3, max: 4000 });
  const include = el('input');
  include.type = 'checkbox';
  const before = field('操作前的状态', '', {
    rows: 2,
    placeholder: '如　已选华南地区，列表停在第一页',
  });
  const steps = field('复现步骤，每行一步', '', {
    rows: 3,
    placeholder: '如　点击下一页\n断网后重新连接\n点击重试',
  });
  const after = field('操作后的实际结果', '', { rows: 2, placeholder: '如　直接跳到了第三页' });
  const inputs = h(
    'fieldset',
    'feedback-inputs',
    el('legend', '复现记录'),
    sub('前后状态各用一行，最多 600 字。可写 1 至 8 步，每步最多 240 字。'),
    before.wrap,
    steps.wrap,
    after.wrap,
  );
  // Only offer the reviewed steps from this exact local check. No prior
  // result is a substitute for what the reviewer saw on this version.
  const profile = user.team ? null : user.delivery;
  const pathIndex =
    profile?.sitePaths?.findIndex((_, i) => c.check === 'web-path-' + (i + 1)) ?? -1;
  const local = profile?.checks.find((check) => check.id === c.check);
  if (
    pathIndex >= 0 &&
    local &&
    local.when === c.criterion.when &&
    local.expect === c.criterion.expect &&
    profile.combinations.some((g) => g.id === c.combination && g.checks.includes(c.check))
  ) {
    const path = profile.sitePaths[pathIndex];
    const useSteps = h(
      'button',
      'ghost',
      path.expanded ? '带入已核对的详情步骤' : '带入已核对的按钮步骤',
    );
    useSteps.type = 'button';
    useSteps.onclick = () => {
      if (steps.input.value.trim()) return;
      steps.input.value = [
        ...path.steps.map((s) => '点击「' + s + '」'),
        ...(path.expanded ? ['展开「' + path.expanded + '」'] : []),
      ].join('\n');
      steps.input.focus();
      steps.input.dispatchEvent(new Event('input'));
    };
    steps.input.addEventListener('input', () => {
      useSteps.disabled = !!steps.input.value.trim();
    });
    inputs.insertBefore(actions(useSteps), steps.wrap);
  }
  const editor = h(
    'div',
    'feedback-editor',
    description.wrap,
    el('label', include, el('span', '补充复现步骤与前后状态')),
    inputs,
  );
  const preview = el('div');
  const visibleTo = user.team ? '可查看这项工作的成员会看到反馈。' : '反馈保存在个人工作区。';
  let reviewed;
  function invalid(item, message) {
    item.input.focus();
    throw Error(message);
  }
  function readIssue() {
    if (!description.read()) invalid(description, '请写下看到的问题。');
    const issue = { ...keyOf(c), description: description.read() };
    if (include.checked) issue.reproduction = readReproduction(before, steps, after);
    return issue;
  }

  const { form, submit: send } = popup(
    '反馈这一版的问题',
    [
      sub('目标 r' + w.rev + ' · 当前版本 ' + w.candidate.slice(0, 12)),
      feedbackScope(w, c),
      sub(visibleTo + ' 只提交你填写的内容和检查、版本标识。请先删去凭据和敏感数据。'),
      editor,
      preview,
    ],
    '提交反馈',
    async () => {
      if (!reviewed && include.checked) {
        const issue = readIssue();
        const title = el('h3', '核对分享内容');
        title.tabIndex = -1;
        const edit = button('返回修改', () => {
          reviewed = undefined;
          preview.replaceChildren();
          editor.hidden = false;
          send.textContent = '预览反馈';
          form.querySelector('.error').textContent = '';
          description.input.focus();
        });
        preview.replaceChildren(
          title,
          sub('请逐项检查并手动脱敏。内容已在本页预览，尚未提交。'),
          text(issue.description),
          reproductionView(issue.reproduction),
          edit,
        );
        form.querySelector('.error').textContent = '';
        reviewed = issue;
        editor.hidden = true;
        send.textContent = '确认提交反馈';
        title.focus();
        return false;
      }
      await submit({ type: 'feedback', ...target(w), issue: reviewed ?? readIssue() });
    },
  );
  function toggle() {
    inputs.hidden = inputs.disabled = !include.checked;
    send.textContent = include.checked ? '预览反馈' : '提交反馈';
    form.querySelector('.error').textContent = '';
  }
  include.onchange = toggle;
  toggle();
}
// Use the same key order as the command receipt digest for JSON payloads.
function orderedRecord(value) {
  if (Array.isArray(value)) return '[' + value.map(orderedRecord).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + orderedRecord(value[key]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}
async function matchesRetestRecord(w, q, data) {
  const { project, work, issue, criterion, group, observation, closure } = data;
  const { retest: _derived, ...reported } = q;
  if (
    project !== w.project ||
    work !== w.work ||
    orderedRecord(issue) !== orderedRecord(reported) ||
    issue.resolved.kind !== 'verified' ||
    closure.work !== w.work ||
    closure.type !== 'close' ||
    closure.seq !== q.resolved.event ||
    closure.seq > w.seq ||
    closure.actor !== q.resolved.by ||
    closure.candidate !== q.resolved.on ||
    closure.rev < q.rev ||
    closure.rev > w.rev ||
    closure.rev !== observation.rev ||
    closure.window !== observation.window ||
    closure.candidate !== observation.candidate ||
    criterion.id !== q.check ||
    group.id !== q.combination ||
    !group.checks.includes(q.check) ||
    observation.check !== q.check ||
    observation.combination !== q.combination ||
    observation.method !== criterion.method ||
    !validOperator(observation) ||
    observation.outcome !== 'pass' ||
    observation.event !== closure.retest.event ||
    observation.event <= q.opened ||
    observation.event >= closure.seq ||
    observation.observedAt <= q.openedAt ||
    !Number.isSafeInteger(closure.at) ||
    observation.observedAt > closure.at ||
    !Array.isArray(observation.loaded) ||
    (!observation.loaded.length && observation.method !== 'review')
  )
    return false;
  if (closure.rev === w.rev) {
    // The API returns the original report's criterion and combination.
    // A later revision may have moved the citation or added other checks.
    const groupNow = w.goal.combinations.find((g) => g.id === group.id);
    const checkNow = w.goal.checks.find((c) => c.id === criterion.id);
    if (
      !groupNow?.checks.includes(q.check) ||
      !checkNow ||
      group.environment !== groupNow.environment ||
      group.consumer !== groupNow.consumer ||
      group.data !== groupNow.data ||
      orderedRecord({ ...criterion, origin: null }) !== orderedRecord({ ...checkNow, origin: null })
    )
      return false;
  }
  const bytes = new TextEncoder().encode(orderedRecord(observation));
  return (await sha256(bytes)) === closure.retest.finding;
}
function renderRetestRecord(panel, { issue, criterion, group, observation, closure }) {
  panel.replaceChildren(
    line(el('h3', '当时的复验记录'), tag('历史只读')),
    sub('仅说明关闭反馈时采用的记录。不能证明当前版本、权限或证据持续有效。'),
    text(
      '报告版本 ' + issue.candidate.slice(0, 12) + ' → 复验版本 ' + closure.candidate.slice(0, 12),
    ),
    sub('报告目标 r' + issue.rev + ' → 复验目标 r' + closure.rev + ' · 观察轮次 ' + closure.window),
    feedbackConditions(criterion, group),
    h(
      'div',
      'feedback-current',
      caption('当时实际结果'),
      text(observation.actual),
      sub(sourceLabel(observation)),
      sub('提交账号 ' + observation.producer + ' · ' + date(observation.observedAt)),
      sub('观察位置　' + observation.route),
      sub(
        !observation.loaded.length
          ? '未核实实际加载的构建。'
          : '记录了 ' + observation.loaded.length + ' 个加载组件。',
      ),
    ),
    text('关闭人 ' + closure.actor + ' · ' + date(closure.at)),
    sub('关闭依据　' + issue.resolved.reason),
    details('核对版本与观察标识', {
      reported: issue.candidate,
      retested: closure.candidate,
      observation: observation.event,
      reference: observation.reference,
      operator: observation.operator,
      finding: closure.retest.finding,
      loaded: observation.loaded,
      closed: closure.seq,
    }),
  );
}
function retestRecord(w, q) {
  const root = h('div', 'feedback-record');
  const panel = h('section', 'feedback-history');
  panel.id = 'retest-' + q.id;
  panel.dataset.feedbackHistory = '';
  panel.setAttribute('aria-label', '历史复验详情');
  panel.setAttribute('aria-live', 'polite');
  const version = revision;
  const locationAtOpen = location.hash;
  const login = session;
  let sequence = 0;
  async function loadRecord(ticket) {
    const active = () =>
      ticket === sequence &&
      !panel.hidden &&
      panel.isConnected &&
      version === revision &&
      locationAtOpen === location.hash &&
      login === session &&
      user?.project === w.project;
    panel.replaceChildren(sub('正在核对当时的复验记录…'));
    panel.setAttribute('aria-busy', 'true');
    try {
      const data = await api('works/' + w.work + '/feedback/' + q.id);
      if (!active()) return;
      const valid = await matchesRetestRecord(w, q, data).catch(() => false);
      if (!active()) return;
      if (valid) renderRetestRecord(panel, data);
      else panel.replaceChildren(text('复验记录与这条反馈不一致，请重新读取当前工作。', 'warning'));
    } catch (error) {
      if (!active() || error.staleSession) return;
      if (error.status === 401 || (error.status === 403 && error.code === 'UNAVAILABLE')) {
        showError(error);
        return;
      }
      panel.replaceChildren(
        text('暂时无法核对这条复验记录，请确认访问权限和连接后重新展开。', 'warning'),
      );
    } finally {
      if (active()) panel.removeAttribute('aria-busy');
    }
  }
  const toggle = button('查看当时的复验', () => {
    sequence++;
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    toggle.textContent = panel.hidden ? '查看当时的复验' : '收起当时的复验';
    if (panel.hidden) {
      panel.replaceChildren();
      panel.removeAttribute('aria-busy');
    } else void loadRecord(sequence);
  });
  toggle.setAttribute('aria-controls', panel.id);
  toggle.setAttribute('aria-expanded', 'false');
  panel.hidden = true;
  root.append(toggle, panel);
  return root;
}
function confirmFeedback(r, q, c, observation) {
  const close = (reason, confirmed) =>
    submit({
      type: 'close',
      ...target(r.work),
      issueId: q.id,
      evidence: r.evidence,
      reason,
      confirmed,
    });
  if (!q.reproduction)
    return comment('确认已用同样条件复验', '关闭本条反馈', close, observedText(observation));
  const reason = field('理由与依据', '', { rows: 3, max: 4000 });
  const confirm = el('input');
  confirm.type = 'checkbox';
  confirm.required = true;
  const { event, finding, candidate } = q.retest;
  popup(
    '核对复验结果',
    [
      sub('报告版本 ' + q.candidate.slice(0, 12) + ' → 当前版本 ' + candidate.slice(0, 12)),
      feedbackScope(r.work, c),
      reproductionView(q.reproduction),
      h('div', 'feedback-current', caption('当前观察 · 记录 ' + event), observedText(observation)),
      sub('检查通过后还需按原步骤复验。仅在实际完成并确认问题已解决后勾选。'),
      reason.wrap,
      el('label', confirm, el('span', '已按上述步骤在当前版本复验')),
    ],
    '关闭本条反馈',
    () => {
      if (!confirm.checked) throw Error('请按原步骤完成复验，再确认关闭。');
      return close(reason.read(), { event, finding });
    },
  );
}
function feedbackRetest(row, r, q, c) {
  const w = r.work;
  const test = q.retest;
  const states = {
    waiting: '还缺少反馈之后同一检查的有效观察。',
    incomplete: '观察记录尚未读全，请先核对完整范围。',
    unconfirmed: '仍需核对观察是否适用于当前版本和相同的验证条件。',
    conflict: '同一检查出现矛盾结果，请先查明原因。',
    failed: '这项检查仍未通过，请查看实际结果。',
    ready: q.reproduction
      ? '已有通过记录，请按原步骤确认问题是否解决。'
      : '已有通过记录，等待复验确认。',
  };
  const current = !!(w.candidate && test?.candidate === w.candidate && c);
  const observation =
    current &&
    c.facts.find(
      (f, index) =>
        index === test.factIndex &&
        f.event === test.event &&
        f.method === c.criterion.method &&
        validOperator(f) &&
        f.event > q.opened &&
        f.observedAt === test.observedAt &&
        f.observedAt > q.openedAt &&
        f.combination === q.combination &&
        f.check === q.check &&
        f.candidate === w.candidate &&
        f.rev === w.rev &&
        f.window === w.window,
    );
  let state = current ? test.state : 'waiting';
  if (!r.complete) state = 'incomplete';
  else if (
    w.pending ||
    (state === 'ready' &&
      (observation?.outcome !== 'pass' || c.state !== 'pass' || (q.reproduction && !test.finding)))
  )
    state = 'unconfirmed';
  row.dataset.retest = state;
  if (observation)
    row.append(
      h(
        'div',
        'feedback-current',
        caption('当前观察 · ' + w.candidate.slice(0, 12) + ' · 记录 ' + observation.event),
        observedText(observation),
        sub('提交账号 ' + observation.producer + ' · ' + date(observation.observedAt)),
      ),
    );
  const missingIdentity =
    state === 'unconfirmed' &&
    q.reproduction?.scene &&
    c?.facts.some(
      (f) =>
        f.event > q.opened &&
        f.observedAt > q.openedAt &&
        f.method === 'review' &&
        !f.loaded?.length,
    );
  const message = sub(
    missingIdentity
      ? '这条反馈需要核实实际加载的组件版本。请使用对应的交付文件按原步骤复验，未核实组件的体验记录不足以确认修复。'
      : (states[state] ?? states.unconfirmed),
  );
  row.append(message);
  if (
    w.archived ||
    w.pending ||
    !w.candidate ||
    (!has('contributor') && !has('verifier') && !has('reviewer')) ||
    (w.goal.independent && w.author === user.actor) ||
    (q.reporter !== user.actor && !r.mayReview)
  )
    return;
  if (state === 'ready')
    row.append(button('确认已解决', () => confirmFeedback(r, q, c, observation)));
  row.append(
    button(
      '撤回反馈',
      () =>
        comment('撤回不表示已验证问题解决', '留下依据并撤回', (reason) =>
          submit({ type: 'withdraw', ...target(w), issueId: q.id, evidence: r.evidence, reason }),
        ),
      'ghost',
    ),
  );
}
function comment(title, action, fn, context = null) {
  const reason = field('理由与依据', '', { rows: 4 });
  popup(title, [context, reason.wrap], action, () => fn(reason.read()));
}
function prepareRegression(w, issue, row) {
  const identifier = (name) => {
    const f = field(name, '', { max: 96 });
    f.input.pattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
    f.input.title = '以字母或数字开头，可使用英文字母、数字、点、短横线和下划线';
    return f;
  };
  const hash = (name) => {
    const f = field(name);
    f.input.pattern = '[0-9a-f]{64}';
    f.input.title = '64 位小写 SHA-256';
    return f;
  };
  const id = identifier('建议标识');
  const resource = identifier('资源标识');
  const originCluster = identifier('来源工程组');
  const expires = field('有效期至（本地时间）', '', { type: 'datetime-local' });
  const reason = field('建议理由', '', { rows: 2, max: 400 });
  const terms = field('适用词', '', { placeholder: '如 筛选，分页' });
  const exclude = field('排除词', '', { optional: true, placeholder: '可选' });
  const when = field('执行什么操作', '', { max: 500 });
  const expect = field('应该出现什么结果', '', { max: 500 });
  const subject = field('观察位置', 'regression', { options: subjects });
  const original = hash('原资源版本'),
    updated = hash('新资源版本');
  const protection = hash('保护样例'),
    irrelevant = hash('无关样例');
  const editor = el(
    'div',
    sub('核对新版复验　' + issue.candidate.slice(0, 12) + ' → ' + issue.resolved.on.slice(0, 12)),
    text(
      '请用脱敏后的通用表述。预览时会将填写内容发给本项目服务，请勿填写个人信息、原始反馈或凭据。',
    ),
    h('div', 'row', id.wrap, resource.wrap, originCluster.wrap, expires.wrap),
    el('hr'),
    sub(
      '原始目标需包含全部适用词，出现任一排除词就跳过。每组最多 6 个词，每词 2–64 字，用逗号分隔。',
    ),
    h('div', 'row', terms.wrap, exclude.wrap),
    subject.wrap,
    when.wrap,
    expect.wrap,
    reason.wrap,
    el('hr'),
    sub(
      '填写原工程中实际改动前后的资源摘要，以及应保持正常和无关的两份样例摘要。均为 64 位小写 SHA-256。',
    ),
    original.wrap,
    updated.wrap,
    protection.wrap,
    irrelevant.wrap,
  );
  const preview = el('div');
  let proposal;
  function read() {
    const words = (f) =>
      f
        .read()
        .split(/[,，、]/u)
        .map((v) => v.trim().normalize('NFKC').toLowerCase())
        .filter(Boolean);
    const include = words(terms),
      omit = words(exclude);
    const all = [...include, ...omit];
    if (
      !include.length ||
      include.length > 6 ||
      omit.length > 6 ||
      all.some((t) => t.length > 64 || !/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(t)) ||
      new Set(all).size !== all.length
    )
      throw Error(
        '请填写 1–6 个适用词，排除词最多 6 个。每词含至少两个文字或数字，最多 64 字，不能重复或冲突。',
      );
    const until = new Date(expires.read()).getTime();
    if (!(until > Date.now())) throw Error('请选择将来的有效期。');
    if (original.read() === updated.read() || protection.read() === irrelevant.read())
      throw Error('请核对资源版本确实有变化，且保护样例与无关样例不同。');
    return {
      id: id.read(),
      resource: resource.read(),
      originCluster: originCluster.read(),
      expires: until,
      reason: reason.read(),
      original: original.read(),
      revision: updated.read(),
      protection: protection.read(),
      irrelevant: irrelevant.read(),
      regression: {
        work: w.work,
        issue: issue.id,
        subject: subject.read(),
        when: when.read(),
        expect: expect.read(),
        terms: include,
        exclude: omit,
      },
    };
  }
  const prepare = '预览回归建议';
  popup('准备回归建议', [editor, preview], prepare, async (form, submit) => {
    const error = form.querySelector('.error');
    error.textContent = '';
    try {
      if (proposal) {
        const receipt = await api('evaluate/propose', proposal);
        if (row.isConnected)
          row.append(
            line(el('strong', '已提交回归建议'), tag(receipt.id, 'good')),
            sub(
              '请另一位评审检查隐私及失败、保护和无关样例，再由第三人用未见过的工程和任务独立后测。符合条件后才会向团队建议。',
            ),
            details('查看建议回执', receipt),
          );
        return;
      }
      const input = read();
      const result = await api('evaluate/prepare', input);
      if (!form.isConnected || !modal.open) return;
      if (JSON.stringify(read()) !== JSON.stringify(input)) throw Error('表单已修改，请重新预览。');
      proposal = result;
      const title = byId('dialog-title');
      const back = button('返回修改', () => {
        if (submit.disabled) return;
        proposal = undefined;
        title.textContent = '准备回归建议';
        editor.hidden = false;
        preview.replaceChildren();
        error.textContent = '';
        submit.textContent = prepare;
        id.input.focus();
      });
      const payload = el('pre', JSON.stringify(proposal, null, 2));
      payload.tabIndex = 0;
      editor.hidden = true;
      title.textContent = prepare;
      title.tabIndex = -1;
      preview.replaceChildren(
        text(proposal.regression.when + ' → ' + proposal.regression.expect),
        sub(
          '项目 ' +
            proposal.scope +
            ' · ' +
            proposal.resource +
            ' · 有效至 ' +
            date(proposal.expires),
        ),
        text('请核对以下完整内容。确认后仅提交给团队评审，尚未向其他任务推荐。'),
        payload,
        back,
      );
      submit.textContent = '确认提交建议';
      title.focus();
      return false;
    } catch (err) {
      if (err.code === 'REGRESSION_STALE')
        throw Error('反馈或参与者授权已变化，暂时无法提交。请核对新版复验和项目权限。');
      if (err.code === 'EXPIRED') throw Error('有效期已过，请修改后重新预览。');
      if (err.code === 'CONFLICT')
        throw Error('该建议标识已被使用，请核对原建议，或返回修改标识后重新预览。');
      if (proposal && (!err.status || err.status >= 500) && !err.staleSession)
        throw Error('未能确认提交结果。请保留当前预览，恢复连接后再次确认同一份建议。');
      throw err;
    }
  });
}
function upload(w) {
  const input = el('input');
  input.type = 'file';
  input.accept = '.json';
  input.required = true;
  const status = sub('选择文件后先在浏览器内核对。确认交付时才会提交。');
  status.role = 'status';
  const detail = el('pre', '等待选择清单');
  const submitPreview = popup(
    '交付有来源的成果',
    [
      text('选择开发者交回的成果文件，核对工作、版本和内容。'),
      sub('只提交清单与引用。请检查摘要和分享范围。'),
      el(
        'details',
        el('summary', '已有独立构建的清单？'),
        sub('普通清单没有工作标识。请独立核对来源和适用范围。'),
        el('pre', 'clinx capture --root . --file build.json --json'),
      ),
      user.team && user.artifacts
        ? sub('若要同时发送一个组件文件，请取消并选择「交付并分享文件」。')
        : null,
      w.candidate && user.team
        ? text('换版后会移除旧版受管文件，新版需要重新验证与验收。', 'warning')
        : null,
      input,
      status,
      detail,
    ],
    '交付本版',
    async () => {
      if (!parsed) throw Error('请先读取有效清单。');
      return submit({
        type: 'deliver',
        work: w.work,
        expected: w.seq,
        rev: w.rev,
        ...parsed,
      });
    },
  );
  let parsed;
  const { submit: confirm, form } = submitPreview;
  confirm.disabled = true;
  input.onchange = async () => {
    parsed = null;
    confirm.disabled = true;
    form.querySelector('.error').textContent = '';
    detail.textContent = '';
    const file = input.files[0];
    const current = () => file === input.files[0] && form.isConnected && modal.open;
    status.textContent = file ? '正在核对文件…' : '等待选择清单';
    if (!file) return;
    try {
      if (file.size > 1024 * 1024) throw Error('清单超过 1 MiB');
      const json = JSON.parse(await file.text());
      if (!current()) return;
      if (!json || typeof json !== 'object') throw Error('请选择有效的成果文件。');
      let content = json,
        returnRef;
      if ('kind' in json || 'key' in json || 'digest' in json) {
        const { kind, key, digest } = json;
        if (kind !== 'clinx-return' || Object.keys(json).length !== 4 || !json.content)
          throw Error('请使用完整的回交文件。');
        const hash = (value) => sha256(new TextEncoder().encode(orderedRecord(value)));
        const expected = await hash({ kind: 'clinx-return-target/v1', work: w });
        if (key !== expected)
          throw Error('文件属于其他工作或更早的版本。请重新获取开发交接说明并核对成果。');
        if (digest !== (await hash({ kind, key, content: json.content })))
          throw Error('成果摘要不一致，请重新采集。');
        if (!current()) return;
        content = json.content;
        returnRef = { key, digest };
      }
      if (!content.label || !Array.isArray(content.components) || !content.components.length)
        throw Error('请提供包含名称及组件的清单。');
      detail.textContent = JSON.stringify(content, null, 2);
      status.textContent = returnRef
        ? '与当前打开的工作一致 · 目标 r' +
          w.rev +
          ' · 事件 #' +
          w.seq +
          '。来源、运行效果和分享范围仍需核对。'
        : '普通清单未关联工作，请自行核对来源、版本与适用范围。';
      parsed = { content, ...(returnRef ? { returnRef } : {}) };
      confirm.disabled = confirm.hasAttribute('data-waiting-for');
    } catch (err) {
      if (!current()) return;
      status.textContent = '文件未采用。';
      showError(err);
    }
  };
}
function cellObservations(c, inReview = false) {
  const recent = c.facts.slice(-3);
  const panel = consumerPanel(c, { h, open: c.state !== 'pass' });
  const rows = panel ? [panel] : [];
  for (const f of recent) {
    const source = sourceLabel(f) + ' · 提交账号 ' + f.producer + ' · ' + date(f.observedAt);
    if (panel && f.event === c.inspection.event) {
      panel.append(sub(source), sub(f.actual));
    } else {
      const label = observationSummary(f);
      rows.push(
        el(
          'div',
          text(label),
          sub(inReview ? sourceLabel(f) : source),
          label === f.actual ? null : el('details', el('summary', '原始观察'), text(f.actual)),
        ),
      );
    }
  }
  return rows;
}
function worksheet(result) {
  return reviewSheet(result, {
    el,
    h,
    sub,
    text,
    field,
    button,
    actions,
    popup,
    cellObservations,
    keyOf,
    categories,
    stateLabels,
    submit,
    target,
    user,
    api,
  });
}
const answerFields = {
  explanation: [
    ['summary', '调查结论', '写明已确认的原因，或为何还不能判断'],
    ['evidence', '定位依据', '注明与本次现象相关的文件位置或已有记录'],
    ['counterevidence', '反证条件', '什么现象会推翻这个判断？'],
    ['unknowns', '仍未确认', '缺哪些信息？没有已知缺口时请明确说明'],
    ['recheck', '复查路径', '给出别人能在约定范围内核对的最短路径'],
  ],
  patch: [
    ['summary', '补丁说明', '要修复的现象和改动理由'],
    ['baseline', '补丁基线', '生成差异时的版本、文件和本地改动'],
    ['diff', '统一差异文本', '粘贴完整的 unified diff，包括 ---、+++ 和 @@ 行'],
    ['protected', '需要保留的行为', '原本正确的相邻行为和不能改动的部分'],
    ['unverified', '未验证项', '写明没运行的检查和仍需确认的效果'],
  ],
};
function answerPart(answer) {
  const view = el('div');
  view.dataset.answer = answer.kind;
  for (const [key, label] of answerFields[answer.kind]) {
    if (key === 'diff') {
      const raw = el('pre', answer.diff);
      raw.tabIndex = 0;
      raw.setAttribute('aria-label', '只读差异文本');
      view.append(el('h3', label), raw);
    } else view.append(el('h3', label), text(answer[key]));
  }
  return view;
}
function answerView(answer, preview = false) {
  const view = answerPart(answer);
  if (answer.bases) {
    if (preview)
      view.append(text('下列补丁路径和整文件指纹将随答复共享并保留在历史中。', 'warning'));
    view.append(declaredBases(h, answer.bases, preview));
  }
  if (answer.explanation) view.prepend(answerPart(answer.explanation), el('hr'));
  view.append(
    sub(
      answer.kind === 'patch'
        ? '这里只展示差异，不应用补丁，不代表已经验证。'
        : '答复供核对，不代表已修复或验收。',
    ),
  );
  return view;
}
function replyToWork(w, version, route, previous) {
  const scope = w.agreement.scope;
  const kind = scope.outcome;
  requireReceipt();
  const current = () =>
    version === revision && route === location.hash && w.goal.executor === user?.actor;
  if (!current()) throw Error('工作已变化，请刷新后再交回答复。');
  const editor = el('div'),
    review = el('div');
  function partFields(part, value, heading) {
    const container = heading ? el('fieldset', el('legend', heading)) : editor;
    if (heading) editor.append(container);
    return answerFields[part].map(([key, label, placeholder]) => {
      const diff = key === 'diff';
      const { wrap, input } = field(label, value?.[key] ?? '', {
        rows: diff ? 8 : 2,
        placeholder,
      });
      input.autocomplete = 'off';
      if (diff) {
        input.spellcheck = false;
        input.dir = 'ltr';
      }
      container.append(wrap);
      return { part, key, label, input, max: diff ? 32768 : 4000 };
    });
  }
  const fields = scope.explain
    ? [
        ...partFields('explanation', previous?.explanation, '1　原因与依据'),
        ...partFields(kind, previous, '2　补丁和保护项'),
      ]
    : partFields(kind, previous);
  const fingerprints =
    kind === 'patch'
      ? patchReview({
          h,
          button,
          editor,
          diff: fields.find((f) => f.key === 'diff').input,
        })
      : null;
  if (fingerprints) {
    if (previous?.bases) editor.append(sub('上次的原文件指纹不会沿用。如需附上，请重新选择文件。'));
    editor.append(fingerprints.panel);
  }
  let reviewed;
  const { form, submit: confirm } = popup(
    replyLabel(scope),
    [
      text(w.goal.title + '　·　目标 r' + w.rev),
      sub(scopeSummary(scope)),
      text(
        '答复及更新会保留在工作历史中，对有权查看工作的人可见。请先移除凭据、个人信息和不宜共享的内容。',
        'warning',
      ),
      w.reply ? sub('本次会形成新记录。请交回完整内容，上一份答复仍可在历史中查阅。') : null,
      editor,
      review,
    ],
    '核对答复',
    async () => {
      if (!current() || !form.isConnected || !modal.open)
        throw Error('工作已变化，请刷新后再交回答复。');
      if (reviewed) return editWork(w, { type: 'reply', rev: w.rev, answer: reviewed });
      const answer = { kind };
      if (scope.explain) answer.explanation = { kind: 'explanation' };
      for (const { part, key, label, input, max } of fields) {
        const value = key === 'diff' ? input.value : input.value.trim();
        if (!value.trim() || value.length > max) {
          input.focus();
          throw Error('请填写「' + label + '」，最多 ' + max + ' 个字符。');
        }
        const entry = part === kind ? answer : answer.explanation;
        entry[key] = value;
      }
      if (kind === 'patch' && !isReviewDiff(answer.diff)) {
        fields.find((f) => f.key === 'diff').input.focus();
        throw Error('请提供包含 ---、+++ 和 @@ 行以及实际改动的统一差异文本。');
      }
      const bases = fingerprints?.take(answer.diff);
      if (bases) answer.bases = bases;
      reviewed = answer;
      editor.hidden = true;
      const change = button(
        '返回编辑',
        () => {
          requireReceipt();
          reviewed = undefined;
          review.replaceChildren();
          editor.hidden = false;
          confirm.textContent = '核对答复';
          form.querySelector('.error').textContent = '';
          fields[0].input.focus();
        },
        'ghost',
      );
      review.replaceChildren(change, answerView(reviewed, true));
      confirm.textContent = '确认交回';
      change.focus({ preventScroll: true });
      modal.scrollTop = 0;
      return false;
    },
    { focusHeading: true },
  );
  // Keep no draft outside this dialog. In particular never retain a diff in
  // the pending request marker, the next route or a different user's form.
  modal.addEventListener(
    'close',
    () => {
      fingerprints?.clear();
      if (!modal.open) form.remove();
    },
    { once: true },
  );
}
async function history(w, box, after = 0) {
  const page = await api('works/' + w.work + '/history?after=' + after);
  box.querySelector('button')?.remove();
  for (const item of page.items) {
    const r = item.receipt;
    if (r.type === 'reply') {
      box.append(
        el(
          'details',
          el('summary', r.seq + ' · 答复 · 目标 r' + r.rev + '　' + r.actor + '　' + date(r.at)),
          answerView(item.command.answer),
          details('查看原始记录', item),
        ),
      );
      continue;
    }
    const node = details(r.seq + ' · ' + r.type + '　' + r.actor + '　' + date(r.at), item);
    box.append(node);
  }
  if (page.next) box.append(button('继续读取历史', () => history(w, box, page.next)));
}
function renewPreview(w, current) {
  const address = field('新的预览地址', '', { type: 'url', max: 1500, placeholder: 'https://…' });
  const remove = el('input');
  remove.type = 'checkbox';
  remove.onchange = () => {
    address.input.disabled = remove.checked;
    address.input.required = !remove.checked;
  };
  const reason = field('变更原因', '', { rows: 2 });
  popup(
    '重新准备预览',
    [
      text('当前入口　' + (current || '未提供')),
      sub(
        '请先在原工具中准备同一构建。地址将对这项工作的成员可见。仅支持 HTTPS 或本机 HTTP，请勿包含凭证、查询参数或片段。',
      ),
      address.wrap,
      current ? el('label', remove, '移除当前入口，不设置新地址') : null,
      reason.wrap,
      text(
        '此操作保留构建和历史，开启新一轮验证。旧的通过和接受决定不再适用。不会启动服务或自动访问地址。',
      ),
    ],
    '更新入口并重新验证',
    async () => {
      const preview = remove.checked ? null : address.read();
      if (preview && new URL(preview).href === (current && new URL(current).href))
        throw Error('入口没有变化。只需复验时，请使用“重新验证”。');
      return submit({ type: 'restart', ...target(w), reason: reason.read(), preview });
    },
  );
}
function transfer(w) {
  const who = field('新审阅人，留空退回可认领列表', '', { optional: true });
  const why = field('交接说明', '', { rows: 3 });
  popup(
    '交接审阅',
    [
      text(
        '交接后保留成果、有效观察和未解决的反馈。新审阅人需要重新作出决定。定向分享的文件会失效，交还原审阅人也不会恢复。请分享者撤回后重新分享。面向所有工作读者的文件不受影响。',
      ),
      who.wrap,
      why.wrap,
    ],
    '确认交接',
    () =>
      editWork(w, {
        type: 'assign',
        reviewer: who.read() || null,
        reason: why.read(),
      }),
  );
}
function permalink(w, evidence) {
  return '#version/' + w.project + '/' + w.work + '/' + w.seq + '/' + w.candidate + '/' + evidence;
}
function changedComponents(old, current) {
  const all = [...new Set([...old.components, ...current.components].map((c) => c.id))];
  return all.map((id) => {
    const before = old.components.find((c) => c.id === id),
      after = current.components.find((c) => c.id === id);
    const how = !before
      ? '新增'
      : !after
        ? '移除'
        : [
            before.source === after.source ? '' : '源码',
            before.artifact === after.artifact ? '' : '制品',
            before.recipe === after.recipe ? '' : '构建方法',
          ]
            .filter(Boolean)
            .join('、') || '未变化';
    return text(id + '　' + how);
  });
}
async function pinnedView(parts, version) {
  const [project, id, seq, hash, evidence, ...rest] = parts;
  if (
    rest.length ||
    project !== user.project ||
    !/^\d+$/.test(seq) ||
    !/^[a-f0-9]{64}$/.test(evidence) ||
    !/^[a-zA-Z0-9_.-]+$/.test(id)
  )
    throw Error('链接不适用于当前项目，或缺少版本信息。');
  const pinned = await api('works/' + id + '/edition/' + seq);
  if (pinned.receipt.candidate !== hash) throw Error('链接指向的成果与原始记录不一致。');
  const live = await api('works/' + id + '/result');
  if (revision !== version) return;
  if (live.work.seq === Number(seq) && live.evidence === evidence && live.work.candidate === hash) {
    return resultView(id, version, live);
  }
  const item = pinned.content,
    now = live.content;
  main.replaceChildren(
    link('← 返回工作区', '#home'),
    card(
      caption('旧版链接 · 只读'),
      el('h1', item.label),
      text('工作或证据已经变化。这里展示原始交付清单，不沿用当时的决定，也不会自动跳到新版。'),
      sub('目标 r' + pinned.receipt.rev + ' · 记录 ' + seq + ' · 交付人 ' + pinned.author),
      text(item.summary),
      details('查看原始版本', pinned),
      actions(link('核对当前工作', '#work/' + id, 'btn main')),
    ),
  );
  if (now)
    main.append(
      card(
        el('h2', '与当前交付对照'),
        text('当前版本　' + now.label),
        ...changedComponents(item, now),
        sub(item.configuration === now.configuration ? '配置相同' : '配置已更改'),
      ),
    );
}
function needsExperience(c) {
  return (
    c.criterion.category !== 'explore' && c.criterion.method === 'review' && c.state === 'unknown'
  );
}
function localPlanSummary({ preview, request, approval }, scopeShown = false) {
  const { plan, work, prompt } = preview;
  const tool = (entry) =>
    el(
      'div',
      el('code', entry.executable),
      entry.args.length ? el('pre', JSON.stringify(entry.args)) : null,
      sub(
        '单次最多 ' + entry.timeoutMs / 1000 + ' 秒 · 输出上限 ' + entry.maxOutputBytes + ' 字节',
      ),
    );
  const rows = el('dl');
  const row = (title, content) => rows.append(el('dt', title), el('dd', content));
  if (!plan.links?.length) row('工程目录', el('code', plan.root));
  row('宿主 · ' + plan.host.host, tool(plan.host));
  if (plan.host.session) {
    row('继续原会话', el('code', plan.host.session));
    if (plan.host.priorTurn) row('核对过的原回合', el('code', plan.host.priorTurn));
    const remainder = prompt.continuation?.remainder;
    if (remainder) {
      const items = (keys) =>
        el(
          'div',
          ...keys.map((key) => {
            const check = work.goal.checks.find((c) => c.id === key.split('/')[1]);
            return text(check ? check.when + '，预期 ' + check.expect + ' · ' + key : key);
          }),
        );
      row('上次未通过', items(remainder.failed));
      if (remainder.preserve.length) row('需要保持通过', items(remainder.preserve));
      row('复验范围', '这次会重新检查新版本。上次通过的项目若失败，将停止自动修复。');
    }
    row(
      '新一轮授权',
      text('本次授权将沿用原会话上下文，重新启动一轮交付。此前的授权和验收不会沿用。', 'warning'),
    );
  }
  if (user.delivery?.requireMatchingSite)
    row('运行前核对', '授权后用浏览器重开站点，运行页面脚本并核对工程。来源不符时不启动编辑程序。');
  if (user.delivery?.correction && !work.candidate)
    row('纠正范围', '首次修改前还会对照接入时的文件。如果页面已变，请先重新试按。');
  if (user.delivery?.taskLabel) {
    const current = work.goal.checks.find((c) => c.id === 'web-result');
    if (current)
      row(
        '按本次目标核对',
        user.delivery.taskLabel + ' · ' + current.when + ' → ' + current.expect + '。保护项不变。',
      );
  }
  if (!plan.links?.length) row('允许写入', el('div', ...plan.writable.map((file) => text(file))));
  if (plan.buildCommand) row('构建程序', tool(plan.buildCommand));
  else row('构建', '不额外启动构建程序。');
  if (plan.browser) row('浏览器', el('code', plan.browser));
  const checks = el('div');
  for (const probe of plan.probes) {
    checks.append(el('strong', probe.combination + ' · ' + probe.base));
    const list = el('ul');
    for (const test of probe.tests) {
      const c = work.goal.checks.find((c) => c.id === test.check);
      list.append(
        el(
          'li',
          text((test.kind === 'browser' ? '浏览器' : 'HTTP') + ' · ' + test.path),
          sub(c.when + ' → ' + c.expect),
        ),
      );
    }
    checks.append(list);
  }
  if (prompt.followUp) {
    const records = el('div');
    for (const report of prompt.followUp)
      records.append(
        el('strong', report.combination + ' / ' + report.check),
        sub(
          '报告版本 ' +
            report.original.candidate.slice(0, 12) +
            ' · 目标 r' +
            report.original.revision,
        ),
        reproductionView(report),
      );
    row('送往宿主的复现记录', records);
  }
  const pathReview = buttonReview(plan, { el, h, sub });
  if (pathReview) row('按钮操作', pathReview);
  row('交付后复验', checks);
  row(
    '自动修复',
    plan.maxRepairs ? '最多 ' + plan.maxRepairs + ' 轮，每次重新交付并检查。' : '不授权自动修复。',
  );
  row('授权到期', date(plan.expiresAt));
  const review = work.goal.checks.filter((c) => c.method === 'review' && c.category !== 'explore');
  return [
    line(el('h3', work.goal.title), tag('目标 r' + work.rev)),
    sub('目标与边界会传给宿主。请核对命令、可写文件、验证条件与实际发送的内容。'),
    ...(!scopeShown && plan.links?.length ? [linkedScope(plan, { el, h, sub })] : []),
    rows,
    review.length
      ? text('仍需人工体验 ' + review.length + ' 项。工具执行完成后仍需审阅。')
      : text('工具执行完成后仍需单独审阅。'),
    details('查看发送给宿主的内容', prompt),
    details('查看完整计划、文件及程序标识', { request, approval, ...preview }),
    text(
      '程序将以你的系统账户运行，宿主可能发送资料并产生费用。仅在可信的独立工作目录中授权。范围外改动只能事后发现，不能自动撤销。此操作不授权发布或验收。',
      'warning',
    ),
  ];
}
function reportCovered(profile, result, q) {
  const cell = result.cells.find((c) => c.combination === q.combination && c.check === q.check);
  return (
    !!cell &&
    (cell.criterion.method === 'review' ||
      profile.combinations.some((g) => g.id === q.combination && g.checks.includes(q.check)))
  );
}
const missingProbe = '本机方案未覆盖这项自动检查。请补充相同检查和条件的验证步骤后重新启动工作台。';
function canResumeReport(w, q) {
  return Boolean(
    !q.resolved &&
      w.candidate &&
      q.candidate === w.candidate &&
      q.rev === w.rev &&
      q.retest.state === 'waiting',
  );
}
function chooseReports(result, active, run, ticket) {
  const { work: w } = result;
  const open = result.issues.filter((q) => !q.resolved);
  const choices = open.map((q) => {
    const cell = result.cells.find((c) => c.combination === q.combination && c.check === q.check);
    const box = el('input');
    box.type = 'checkbox';
    box.dataset.followUp = '';
    const unavailable = ticket && !canResumeReport(w, q);
    box.disabled = unavailable || !reportCovered(user.delivery, result, q);
    box.value = q.id;
    const before = field('复现前的状态', q.reproduction?.before ?? '', { rows: 2 });
    const steps = field('发给宿主的步骤（每行一步）', q.reproduction?.steps.join('\n') ?? '', {
      rows: 3,
    });
    const after = field('复现后的实际结果', q.reproduction?.after ?? '', { rows: 2 });
    const body = h(
      'fieldset',
      'feedback-inputs',
      el('legend', '核对允许发出的内容'),
      cell ? feedbackScope(w, cell) : null,
      sub('前后状态各限一行 600 字，步骤最多 8 行，每行 240 字。修改这些内容不改变原始反馈。'),
      before.wrap,
      steps.wrap,
      after.wrap,
    );
    body.disabled = body.hidden = true;
    box.onchange = () => {
      body.disabled = body.hidden = !box.checked;
    };
    const node = h(
      'div',
      'entry',
      el('label', box, el('span', q.description)),
      unavailable
        ? sub('这条反馈不符合原会话的续接条件。如仍需处理，可取消后选择「根据反馈准备修复」。')
        : box.disabled
          ? sub(missingProbe)
          : null,
      sub(
        '来自 ' +
          q.candidate.slice(0, 12) +
          ' · ' +
          q.combination +
          ' / ' +
          q.check +
          (q.retest.state === 'ready' ? ' · 已有通过记录，可先核对是否解决。' : ''),
      ),
      body,
    );
    return {
      box,
      node,
      read: () => ({ issueId: q.id, ...readReproduction(before, steps, after) }),
    };
  });
  function edit() {
    if (!active()) return;
    const { form } = popup(
      '根据反馈准备修复',
      [
        ticket
          ? text(
              '仅可选择当前版本和目标下等待复验的反馈。下一步将核对沿用原会话的计划，仍需单独授权。',
            )
          : null,
        sub('选择本轮要处理的反馈，最多 12 条。请先去掉个人信息和敏感数据。'),
        text(
          '反馈描述只作选择提示。仅勾选项的复现内容、编号、检查与版本关联会加到原交付提示中。请在下一步核对完整提示。',
        ),
        ...choices.map((i) => i.node),
        sub('本轮不自动关闭反馈，也不会沿用先前的验收。'),
      ],
      '核对修复计划',
      async (currentForm) => {
        const selected = choices.filter((i) => !i.box.disabled && i.box.checked);
        if (!selected.length || selected.length > 12) throw Error('请选择 1 到 12 条待修复反馈。');
        const followUp = selected.map((i) => i.read());
        const controls = currentForm.querySelectorAll('input:enabled,textarea:enabled');
        controls.forEach((el) => {
          el.disabled = true;
        });
        try {
          await reviewLocalPlan(w, active, run, { followUp, edit, currentForm }, ticket);
        } catch (err) {
          if (err.code === 'FEEDBACK_BASE')
            throw Error(
              '本机文件与待修复版本不一致，或缺少版本输入和产物。请先核对工程目录和交付版本，保留本地修改后再试。',
            );
          throw err;
        } finally {
          controls.forEach((el) => {
            el.disabled = false;
          });
        }
        return false;
      },
    );
    if (form.isConnected) choices.find((i) => !i.box.disabled)?.box.focus();
  }
  edit();
}
async function reviewLocalPlan(w, active, run, repair, ticket) {
  requireReceipt();
  const person = user;
  const inspect = (withSkills) =>
    api('delivery/preview', {
      work: w.work,
      expected: w.seq,
      withSkills,
      ...(repair ? { followUp: repair.followUp } : {}),
      ...(ticket
        ? { continueFrom: { request: ticket.request, action: ticket.action, turn: ticket.turn } }
        : {}),
    })
      .then((data) => checkContinuation(data, ticket, w, repair?.followUp))
      .then((data) => verifyLinkedReview(data, w, person));
  const available = () =>
    active() && (repair ? modal.open && repair.currentForm.isConnected : !modal.open);
  let binding = await inspect(false);
  if (!available()) return;
  let selection, disclosure;
  if (user.library) {
    try {
      selection = (await api('library/scope', { work: w.work, rev: w.rev })).status;
    } catch (e) {
      if (e.status === 401 || e.status === 409 || e.staleSession) throw e;
      disclosure = sub('暂时无法核对已锁定的能力。本次预览不含能力正文。');
    }
  }
  if (!available()) return;
  const include = el('input');
  include.type = 'checkbox';
  const summary = h('div', 'delivery-summary', ...localPlanSummary(binding));
  const locked = selection?.available && selection.selected.length > 0;
  if (selection && !selection.available)
    disclosure = sub(
      '已锁定的能力暂不可用。请在「本轮使用的能力」中核对原因。本次预览不包含这些内容。',
    );
  const { form, submit } = popup(
    '核对本机交付',
    [
      repair ? actions(button('返回修改复现内容', repair.edit)) : null,
      locked
        ? el(
            'label',
            include,
            '带入本轮已锁定的能力并重新预览（' +
              selection.selected.map((i) => i.name).join('、') +
              '）',
          )
        : disclosure,
      summary,
    ],
    '授权本次交付',
    async () => {
      if (!active() || !binding || Boolean(binding.preview.prompt.skills) !== include.checked)
        throw Error('请重新核对本次交付。');
      if (binding.preview.plan.expiresAt <= Date.now())
        throw Error('授权期限已过，请取消后重新核对。');
      requireReceipt();
      const { request, approval } = binding;
      binding = null;
      modal.close();
      await run({ work: w.work, request, approval });
    },
    { focusHeading: true },
  );
  include.onchange = async () => {
    submit.disabled = include.disabled = true;
    form.querySelector('.error').textContent = '';
    summary.replaceChildren(sub('正在重新核对目标、输入与可用能力…'));
    binding = null;
    try {
      const fresh = await inspect(include.checked);
      if (!active() || !form.isConnected || !modal.open) return;
      summary.replaceChildren(...localPlanSummary(fresh));
      binding = fresh;
    } catch (err) {
      if (form.isConnected && modal.open) showError(err);
    } finally {
      submit.disabled = !binding;
      include.disabled = false;
    }
  };
}
function deliveryLabel(job, live) {
  if (job.state === 'unknown' || (job.state === 'running' && !live)) return '执行结果待核对';
  if (job.state === 'running') return '正在本机交付';
  if (job.state === 'released') return '已核对并解除占用';
  if (job.state === 'blocked' && job.reason === 'FEEDBACK') return '等待反馈复验';
  if (job.state === 'blocked' && job.reason === 'REVIEW') return '等待人工体验';
  if (job.state === 'blocked' && job.reason === 'RESOURCE_CONFLICT') return '资源正在使用';
  if (job.state === 'blocked') return '交付已暂停';
  return '交付已结束';
}
function describeJob(job, live, comparison) {
  const action = job.actions.at(-1);
  const execution = job.observations.find((item) => item.id === action?.id)?.execution;
  const question = execution?.question;
  const running = job.state === 'running' && live;
  const unclear = job.state === 'unknown' || (job.state === 'running' && !live);
  const title =
    !running && !unclear && job.rounds.length && !job.stillCurrent
      ? '历史记录'
      : deliveryLabel(job, live);
  const status = tag(title, unclear || job.state === 'blocked' ? 'warn' : '');
  status.role = 'status';
  const block = el('div', line(el('h3', '本机交付 · 目标 r' + job.revision), status));
  if (running) {
    const phase = { host: '宿主执行', build: '构建', deliver: '登记成果', probe: '复验' };
    block.append(
      text(action ? '第 ' + (action.round + 1) + ' 轮 · ' + phase[action.kind] : '正在准备执行'),
      sub('授权至 ' + date(job.expiresAt) + '。关闭页面不会停止交付。'),
    );
    if (question?.decision)
      block.append(
        text(
          (question.decision === 'allow' ? '允许' : '拒绝') +
            '的决定已保存。' +
            (question.claimed ? '宿主通道已领取，等待执行结果。' : '等待宿主通道领取。'),
        ),
      );
  } else if (unclear) {
    block.append(
      text(
        '未能确认原操作已结束。请在启动交付的环境中查原执行、核对文件和回执，勿重复发起。',
        'warning',
      ),
      el('pre', recoveryCommand(job, job.request)),
      sub('沿用原本机存储。若曾指定 --state，请补上相同的目录。'),
    );
  } else {
    const stopped = {
      RESOURCE_CONFLICT:
        '本次' +
        (action?.kind === 'build' ? '构建' : '宿主操作') +
        '尚未启动。请先核对之前的改动，等资源空闲后重新预览并授权。',
      REVIEW: '请按逐项结果补充人工体验，再决定是否接受。',
      STALE: '目标或当前成果已变化，请核对工作记录和本机文件。',
      DRIFT: '输入或执行程序已变化，请检查文件后重新核对计划。',
      PROTECTED: '允许范围外的文件发生了变化。请保留现场并检查差异。',
      STOPPED: '已收到停止请求，请核对执行过的步骤和文件。',
      EXECUTION: '请检查宿主或构建程序的执行记录和本机文件。',
      LIMIT:
        job.rounds.length === 1
          ? '本次未授权自动修复，请检查未通过的项目。'
          : '自动修复次数已用完，请检查未通过的项目。',
      FEEDBACK: '新成果已交付。请按原步骤核对「反馈与复验」中的未解决项，确认实际结果。',
      REGRESSION: '此前通过的检查出现失败，请核对修改范围。',
      UNSELECTED_FAILURE: '本轮未选择的必验项失败，已暂停自动修复。请核对失败原因和下一轮范围。',
      FEEDBACK_BASE: '工程文件与待修复版本不一致。请核对本机版本后再试。',
      NO_PROGRESS: '没有可确认的进一步改善，请检查输入和失败记录。',
      UNCONFIRMED: '尚未确认观察结果，请核对实际加载的版本和适用条件。',
      EXPIRY: '授权已过期，请核对原操作。',
    };
    const last = job.rounds.at(-1);
    if (last && !job.stillCurrent)
      block.append(sub('此记录对应先前的工作或验证状态。请以当前逐项结果为准。'));
    else if (job.state === 'blocked')
      block.append(text(stopped[job.reason] || job.detail || '请查看原始交付记录。'));
  }
  const last = job.rounds.at(-1);
  const trace = el(
    'details',
    el('summary', '交付步骤与原始记录'),
    sub('请求 ' + job.request + ' · 开始于 ' + date(job.startedAt)),
    job.links?.length ? projectDirectories(job) : sub('工程目录　' + job.root),
    last?.changed.length ? sub('最近一轮改动　' + last.changed.join('、')) : null,
    details('查看完整记录和授权摘要', job),
  );
  if (comparison) block.append(comparison);
  block.append(trace);
  return {
    block,
    action,
    question: running && !question?.decision ? question : null,
    unclear,
    running,
  };
}
function localDelivery(box, result, version, mayEdit) {
  const { work: w } = result;
  const restricted = w.agreement.scope.outcome !== 'delivery';
  const profile = user.delivery;
  const route = location.hash;
  const marker = deliveryMarker(user, w.work);
  const person = user;
  const active = () => revision === version && route === location.hash && box.isConnected;
  const statusQuery = 'delivery/status?work=' + encodeURIComponent(w.work);
  const canRun =
    !w.archived &&
    !restricted &&
    !w.pending &&
    !result.accepted &&
    !w.goal.independent &&
    w.goal.executor === user.actor &&
    has('contributor') &&
    has('verifier');
  let timer,
    serial = 0,
    polls = 0,
    lastView = '',
    wasRunning = false,
    failures = 0,
    mutating = false;
  const reschedule = (delay = 1350) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (active()) read();
    }, delay);
  };
  const lock = (busy, mayReconcile = false) => {
    for (const element of main.querySelectorAll('.actions, [data-work-edit]')) {
      if (!box.contains(element) && !element.contains(box) && !element.closest('.pending'))
        element.inert = busy && !(mayReconcile && element.hasAttribute('data-reconcile'));
    }
  };
  const change = async (verb, data) => {
    if (!active() || mutating) return;
    const started = verb === 'run';
    if (started) marker.save(data);
    mutating = true;
    clearTimeout(timer);
    ++serial;
    let slow,
      received,
      waiting = started;
    if (started) {
      lock(true);
      wasRunning = true;
      box.replaceChildren(text('正在核对交付授权…'));
    }
    try {
      const posted = api('delivery/' + verb, data);
      if (started) {
        // The server can commit while the HTTP response is delayed. A matched
        // read may finish the wait, but never replay the original write.
        const observed = new Promise((resolve) => {
          slow = setTimeout(() => {
            if (!active() || !waiting) return;
            const status = sub('授权回执还没收到。可以按请求号查询，请勿重复发起。');
            status.role = 'status';
            box.append(
              status,
              sub('请求号 ' + data.request),
              button('查询原交付', async () => {
                try {
                  const response = await api(
                    statusQuery + '&request=' + encodeURIComponent(data.request),
                  );
                  if (!active() || !waiting) return;
                  checkLocalDelivery(response, person, w, data);
                  resolve(response);
                } catch (e) {
                  if (!active() || !waiting) return;
                  if (e.staleSession || e.status === 401) return showError(e);
                  status.textContent = '暂未确认原交付，请保留请求号，稍后再查。';
                }
              }),
            );
          }, 800);
        });
        received = await Promise.race([posted.then(() => undefined), observed]);
      } else await posted;
      if (active())
        note(
          verb === 'stop'
            ? '停止请求已发送，请等待核对结果。'
            : started
              ? '已提交本次授权，正在核对原请求。'
              : '已提交本次决定，正在核对宿主状态。',
        );
    } catch (err) {
      if (
        started &&
        err.status === 409 &&
        [
          'REVIEW_REQUIRED',
          'ACTIVE',
          'PROFILE_REVOKED',
          'STALE',
          'EXPIRY',
          'DRIFT',
          'USED_APPROVAL',
        ].includes(err.code)
      ) {
        marker.clear(data.request);
        wasRunning = false;
      }
      if (active()) showError(err);
    } finally {
      waiting = false;
      clearTimeout(slow);
      mutating = false;
      lastView = '';
      polls = 0;
      if (active()) await read(received);
    }
  };
  function controls(job) {
    if (!canRun) return;
    if (w.goal.pendingRule) return;
    if (!deliveryFinish(w.goal.finish) || !compareDelivery(profile, w.goal).ready) {
      if (mayEdit)
        box.append(
          line(el('h3', profile.title), tag('本机交付')),
          sub(
            !deliveryFinish(w.goal.finish)
              ? '当前目标为「' +
                  finishLabels[w.goal.finish] +
                  '」。需要本机改动时，请先修改目标并核对项目验证项。'
              : projectChecks(profile, w.goal.detail).conflict ||
                  '目标尚未匹配本机方案。请在修改目标时加入项目验证项，并核对已编辑的检查与条件。',
          ),
          actions(button('修改目标并核对方案', () => editGoal(w.goal, null, w))),
        );
      return;
    }
    const reports = result.issues.filter((q) => !q.resolved);
    const repair = reports.length > 0;
    if (!result.complete || (repair && !reports.some((q) => reportCovered(profile, result, q)))) {
      box.append(
        sub(
          !result.complete
            ? '当前记录不完整，暂不能委托本机执行。请先核对完整范围。'
            : missingProbe,
        ),
      );
      return;
    }
    const reviewing =
      w.candidate &&
      job?.rounds.at(-1)?.candidate === w.candidate &&
      !result.cells.some((c) => c.state === 'fail' || c.state === 'conflict') &&
      !result.issues.some((q) => !q.resolved);
    const container = reviewing ? el('details', el('summary', '需要再改一版？')) : el('div');
    box.append(container);
    container.append(
      line(el('h3', profile.title), tag(profile.host)),
      el(
        'details',
        el('summary', '工程目录与执行上限'),
        projectDirectories(profile),
        sub('授权期 ' + profile.ttlSeconds + ' 秒 · 最多自动修复 ' + profile.maxRepairs + ' 轮'),
      ),
      sub(
        reviewing
          ? '当前成果仍可体验和审阅。重新执行需核对新计划并另行授权。'
          : '可先预览步骤和可写范围。核对时不会执行工程命令。',
      ),
      actions(
        button(
          repair ? '根据反馈准备修复' : reviewing ? '再次核对本机交付' : '核对本机交付',
          () =>
            repair
              ? chooseReports(result, active, (data) => change('run', data))
              : reviewLocalPlan(w, active, (data) => change('run', data)),
          w.candidate ? '' : 'main',
        ),
      ),
    );
    return container;
  }
  function pending(request, differentProjects) {
    box.dataset.deliveryState = 'unconfirmed';
    box.replaceChildren(
      text(
        differentProjects
          ? '交付回执中的工程与本次授权不一致。请查询原交付，勿重复发起。'
          : '本次授权尚未查到回执，请核对原请求，勿重复发起。',
        'warning',
      ),
      el('pre', recoveryCommand(w, request)),
      sub('沿用原本机存储。若曾指定 --state，请补上相同的目录。'),
      actions(
        button('查询原交付', () => {
          polls = 0;
          return read();
        }),
        button(
          '已人工核实，移除提示',
          () => {
            popup(
              '移除本次待核对提示',
              [
                text(
                  '请在原环境核实进程、工作记录和本机文件。移除提示不会停止进程或撤销文件更改。',
                ),
                sub('请求 ' + request),
              ],
              '已核实原请求',
              () => {
                marker.clear(request);
                return refresh();
              },
            );
          },
          'ghost',
        ),
      ),
    );
    if (++polls < 5) reschedule();
  }
  function display({ delivery: job, canStop, live, inspect }, comparison) {
    const { block, question, action, unclear, running } = describeJob(job, live, comparison);
    box.replaceChildren(block);
    box.dataset.deliveryState = job.state;
    box.dataset.deliveryReason = job.reason;
    const original = { work: w.work, request: job.request, approval: job.approval };
    if (question && canStop) {
      const answer = (decision) =>
        change('answer', { ...original, action: action.id, question: question.digest, decision });
      const title =
        question.kind === 'item/fileChange/requestApproval'
          ? '宿主请求修改文件'
          : '宿主请求执行命令';
      box.append(
        el('h3', title),
        el('pre', question.detail),
        sub(
          restricted
            ? '当前目标不启用本机交付，请拒绝原请求或停止交付。'
            : '请核对实际命令或差异。只在原任务范围内决定本次请求。',
        ),
        actions(
          button('拒绝本次请求', () => answer('decline')),
          restricted
            ? null
            : button('核对并允许', () => {
                popup(
                  title,
                  [
                    el('pre', question.detail),
                    sub('仅适用于当前问题。决定保存后，仍需等待宿主领取和执行。'),
                  ],
                  '允许这一次',
                  async () => {
                    modal.close();
                    await answer('allow');
                  },
                  { focusHeading: true },
                );
              }),
        ),
      );
    }
    let delegation;
    if (inspect && profile.host === 'codex' && !running) {
      const eligible =
        canRun &&
        !unclear &&
        !w.goal.pendingRule &&
        result.complete &&
        deliveryFinish(w.goal.finish) &&
        compareDelivery(profile, w.goal).ready &&
        job.revision === w.rev;
      const feedback = result.issues.some((q) => !q.resolved);
      const run = (data) => change('run', data);
      const resume = feedback
        ? job.state === 'ready-for-review' &&
          job.rounds.at(-1)?.candidate === w.candidate &&
          result.issues.some((q) => canResumeReport(w, q) && reportCovered(profile, result, q))
          ? { kind: 'feedback', start: (ticket) => chooseReports(result, active, run, ticket) }
          : null
        : { kind: 'checks', start: (ticket) => reviewLocalPlan(w, active, run, null, ticket) };
      box.append(
        turnPanel(
          {
            ...continuity(version),
            active,
            refreshStatus: () => read(),
            hold: (busy) => {
              if (delegation) delegation.hidden = busy;
            },
          },
          job,
          inspect,
          eligible ? resume : null,
        ),
      );
    }
    if (running || unclear) {
      if (running && !canStop) box.append(text('正在核对停止结果，请勿重新启动。', 'warning'));
      const row = actions();
      if (canStop) row.append(button('停止交付', () => change('stop', original), 'stop-delivery'));
      row.append(
        button(
          '核对原交付',
          () => {
            polls = 0;
            lastView = '';
            return read();
          },
          'ghost',
        ),
      );
      box.append(row);
    } else delegation = controls(job);
  }
  async function read(received) {
    if (!active() || mutating) return;
    clearTimeout(timer);
    const current = ++serial;
    let response, expected;
    try {
      expected = marker.get();
      response =
        received ??
        (await api(
          statusQuery + (expected ? '&request=' + encodeURIComponent(expected.request) : ''),
        ));
      checkLocalDelivery(response, person, w, expected);
    } catch (err) {
      if (!active() || current !== serial) return;
      lastView = '';
      lock(true);
      if (err.status === 401 || err.staleSession) {
        showError(err);
        return;
      }
      if (expected && err.status !== 403) {
        pending(expected.request, err.differentProjects);
        return;
      }
      box.dataset.deliveryState = 'unconfirmed';
      box.replaceChildren(
        text('交付状态暂时无法确认，请检查连接并核对原请求。', 'warning'),
        sub(err.message),
        button('重读交付状态', () => {
          failures = 0;
          return read();
        }),
      );
      if (++failures < 3) reschedule(3500);
      return;
    }
    if (!active() || current !== serial) return;
    failures = 0;
    const { delivery: job, live } = response;
    if (expected) marker.clear(expected.request);
    const running = job?.state === 'running';
    const busy = running || job?.state === 'unknown';
    lock(Boolean(busy), Boolean(busy && !live));
    if (!job) {
      lastView = '';
      box.dataset.deliveryState = 'idle';
      box.replaceChildren();
      controls();
      return;
    }
    // A delayed receipt can arrive after an entire delivery has finished.
    // Reload the work once before treating the new candidate as current.
    if (!running && (wasRunning || (expected && job?.links?.length))) {
      const editing = modal.open
        ? modal
        : main.querySelector('input:focus,select:focus,textarea:focus');
      if (editing) {
        editing.addEventListener(
          editing === modal ? 'close' : 'blur',
          () => {
            if (active()) refresh();
          },
          { once: true },
        );
        return;
      }
      await refresh();
      return;
    }
    wasRunning = running;
    const stamp = JSON.stringify([
      job.request,
      job.state,
      job.updatedAt,
      job.observations.at(-1),
      response.canStop,
      response.inspect,
      live,
      job.stillCurrent,
    ]);
    if (stamp !== lastView) {
      const focused = box.contains(document.activeElement)
        ? document.activeElement.textContent
        : null;
      const expanded = box.querySelector('details')?.open;
      const comparison = await reproduceComparison(job, result, {
        el,
        h,
        sub,
        text,
        tag,
        needsExperience,
        hash: (value) => sha256(new TextEncoder().encode(orderedRecord(value))),
      });
      if (!active() || current !== serial) return;
      lastView = stamp;
      display(response, comparison);
      if (expanded) box.querySelector('details').open = true;
      if (focused)
        [...box.querySelectorAll('button')]
          .find((b) => b.textContent === focused)
          ?.focus({ preventScroll: true });
    }
    if (running && live) {
      if (++polls <= 500) reschedule(document.hidden ? 12000 : polls <= 40 ? 1000 : 3000);
      else box.append(sub('已暂停自动查询。可手动核对原交付。'));
    }
  }
  box.append(sub('正在读取本机交付状态…'));
  lock(true);
  void read().catch((err) => {
    if (active()) showError(err);
  });
}
async function showInspection(w, cell, version, panel) {
  const current = () => version === revision && !modal.open && panel.isConnected && panel.open;
  if (!current()) return;
  evidenceMonitor?.requireCurrent();
  const url = ['works', w.work, 'inspection', cell.combination, cell.check]
    .map(encodeURIComponent)
    .join('/');
  const documentText = await api(url);
  if (!current()) return;
  const { digest, ...data } = documentText ?? {};
  const valid =
    ['project', 'work', 'rev', 'candidate', 'seq', 'window'].every((key) => data[key] === w[key]) &&
    data.combination === cell.combination &&
    data.check === cell.check &&
    data.event === cell.inspection.event &&
    typeof data.text === 'string' &&
    data.text.trim().length > 0 &&
    digest === (await sha256(new TextEncoder().encode(orderedRecord(data))));
  if (!current()) return;
  evidenceMonitor?.requireCurrent();
  if (!valid)
    throw Object.assign(Error('排查说明与本次记录不符，请重新读取后再试。'), { status: 409 });
  previewNote(documentText, '带回原会话排查');
}
async function showHandoff(w, audience, version, issue) {
  const url =
    'works/' +
    encodeURIComponent(w.work) +
    '/handoff/' +
    (issue ? 'repair/' + encodeURIComponent(issue.id) : audience);
  const documentText = await api(url);
  if (version !== revision || modal.open) return;
  if (
    documentText.audience !== audience ||
    (issue
      ? documentText.issueId !== issue.id ||
        ['rev', 'candidate', 'opened', 'check', 'combination'].some(
          (k) => documentText.original?.[k] !== issue[k],
        )
      : documentText.issueId !== undefined) ||
    ['project', 'work', 'rev', 'candidate', 'seq', 'window'].some(
      (key) => documentText[key] !== w[key],
    )
  )
    throw Object.assign(Error('工作已经变化，请重新读取后再获取交接说明。'), { status: 409 });
  previewNote(
    documentText,
    issue
      ? '按这条反馈继续'
      : audience !== 'builder'
        ? '交给独立复验人'
        : w.agreement.scope.outcome !== 'delivery'
          ? '带回原会话'
          : '交给开发',
  );
}
function previewNote(documentText, title, unsaved = false) {
  const preview = el('textarea');
  preview.rows = 15;
  preview.readOnly = true;
  preview.value = documentText.text;
  preview.setAttribute('aria-label', '交接说明全文');
  popup(
    title,
    [
      text('核对自由文本中是否包含私人信息。复制后由你转交，不会自动发送或授权。'),
      preview,
      unsaved
        ? sub('仅供原会话参考。未保存工作，也不会启动任何程序。')
        : sub('内容摘要 ' + documentText.digest),
    ],
    '复制说明',
    async () => {
      try {
        await navigator.clipboard.writeText(documentText.text);
        note(
          unsaved
            ? '已复制，可粘贴到原会话。未保存工作。'
            : '已复制当前版本的交接说明。工作有变时请重新获取。',
        );
      } catch {
        preview.focus();
        preview.select();
        throw Error('无法自动复制，已选中说明，请手动复制。');
      }
    },
  );
}
async function resultView(id, version, live) {
  const r = live || (await api('works/' + encodeURIComponent(id) + '/result'));
  if (version !== revision) return;
  const { work: w, content } = r;
  if (
    w.project !== user.project ||
    w.work !== id ||
    !(await matchesAgreement(w.agreement, w, r.scope, true))
  )
    throw Error('答复范围与当前目标记录不一致，请刷新核对。');
  if (version !== revision) return;
  const scope = w.agreement.scope;
  const limited = scope.outcome !== 'delivery';
  const replyMatches =
    (!w.reply && !r.answer) ||
    Boolean(
      limited &&
        w.reply &&
        r.answer?.kind === scope.outcome &&
        (scope.explain ? r.answer.explanation?.kind === 'explanation' : !r.answer.explanation) &&
        w.reply.by === w.goal.executor &&
        w.reply.event > w.agreement.event &&
        w.reply.event <= w.seq &&
        (await sha256(new TextEncoder().encode(orderedRecord(r.answer)))) === w.reply.digest,
    );
  if (version !== revision) return;
  const route = location.hash;
  const highlighted = inspectionForAction(r);
  const delivery = !live && !user.team && user.delivery ? h('section', 'local-delivery') : null;
  const recovery =
    !live && !user.team && user.recovery && !delivery ? h('section', 'local-delivery') : null;
  let guidance, builderButton;
  const owner = w.createdBy === user.actor || has('owner');
  const exec = w.goal.executor === user.actor && has('contributor');
  const canCheck = has('reviewer') && (!w.goal.independent || user.actor !== w.author);
  const first = h(
    'section',
    'card accent',
    line(
      caption(finishLabel(w.goal, scope) + '　 /　目标 r' + w.rev),
      tag(w.goal.independent ? '独立审阅' : '个人自验'),
    ),
    el('h1', w.goal.title),
    w.goal.title === w.goal.detail ? null : text(w.goal.detail),
    text(scopeSummary(scope), 'sub'),
    w.goal.brief ? briefSummary(w.goal.brief) : null,
    w.goal.decision
      ? tag('已采用 · ' + w.goal.decision.label)
      : w.goal.pendingRule
        ? text('待决定 · ' + w.goal.pendingRule.question, 'warning')
        : null,
    el('hr'),
    el(
      'h2',
      r.action === 'prepare-patch' && scope.explain
        ? '交回原因、补丁和未验证项'
        : r.action === 'trace-both' && !highlighted
          ? '请逐项核对未通过的检查'
          : nextSteps[r.action],
    ),
    sub(
      (limited ? '审阅人 ' : '必要检查 ' + r.passing + ' / ' + r.required + '　·　审阅人 ') +
        (w.assigned || '待认领') +
        '　·　执行者 ' +
        w.goal.executor,
    ),
  );
  if (!replyMatches)
    first.append(text('答复与当前工作记录不一致，请刷新核对。已隐藏正文和更新入口。', 'warning'));
  else if (w.reply) {
    const { event, by, at } = w.reply;
    first.append(
      sub('目标 r' + w.rev + '　·　记录 #' + event + '　·　' + by + '　·　' + date(at)),
      answerView(r.answer),
    );
    if (!live && !w.archived && !w.pending && r.answer.kind === 'patch') {
      const active = () =>
        version === revision &&
        (route === location.hash || location.hash === '#main') &&
        first.isConnected;
      const review = patchReview({
        h,
        button,
        answer: r.answer,
        work: w,
        async verify() {
          if (!active()) return false;
          try {
            const now = await api('works/' + encodeURIComponent(id) + '/result');
            if (!active()) return false;
            if (modal.open) {
              review.clear('当前操作结束后请重新核对。');
              return false;
            }
            if (
              now.recipientEpoch === r.recipientEpoch &&
              orderedRecord(now.work) === orderedRecord(w) &&
              orderedRecord(now.scope) === orderedRecord(r.scope) &&
              orderedRecord(now.answer) === orderedRecord(r.answer)
            )
              return true;
            review.clear();
            note('工作已变化，请按最新答复重新核对。');
            await refresh();
          } catch (e) {
            if (!active()) return false;
            review.clear('无法确认当前答复，请检查连接后重新核对。');
            if (e.status === 401 || e.status === 403) logout();
            else if (e.status === 404 && !modal.open) await refresh();
          }
          return false;
        },
      });
      first.append(review.panel);
    }
  }
  if (!r.complete)
    first.append(text('结果不完整。缺失不能算通过，请核对本轮完整记录。', 'warning'));
  const problems = r.cells.filter((c) => c.state === 'fail' || c.state === 'conflict');
  const failed = problems.find(
    (c) =>
      c.criterion.category !== 'explore' &&
      (r.action !== 'check-page' || (c.criterion.subject === 'web' && !c.inspection)),
  );
  if (highlighted) {
    const panel = consumerPanel(highlighted, {
      h,
      service: r.action === 'trace-service',
      both: r.action === 'trace-both',
    });
    if (
      r.complete &&
      !w.archived &&
      !w.pending &&
      !w.goal.pendingRule &&
      ['fail', 'unknown'].includes(highlighted.state)
    )
      panel.append(button('查看排查说明', () => showInspection(w, highlighted, version, panel)));
    first.append(
      text(highlighted.criterion.when + '，预期 ' + highlighted.criterion.expect),
      panel,
    );
  } else if (failed) {
    const failure = failed.facts.find((f) => f.outcome === 'fail');
    first.append(
      text(
        failed.criterion.when +
          '，预期 ' +
          failed.criterion.expect +
          '。\n' +
          (failure ? observationSummary(failure) : '请逐项核对本轮观察。'),
        'warning',
      ),
      ...(failure ? [sub(sourceLabel(failure))] : []),
    );
  }
  const exploratoryProblems = problems.filter((c) => c.criterion.category === 'explore');
  if (exploratoryProblems.length)
    first.append(
      sub(
        '另有 ' +
          exploratoryProblems.length +
          ' 项探索建议失败或结果冲突，详见逐项结果。探索建议不计入必要检查。',
      ),
    );
  if (w.goal.restrictions.length) first.append(text(w.goal.restrictions.join(' · '), 'sub'));
  const buttons = actions(),
    secondary = actions();
  if (w.pending) {
    first.append(
      sub('操作号 ' + w.pending.id + ' · ' + w.pending.actor + ' · ' + date(w.pending.at)),
    );
    if (has('owner') || (has('verifier') && w.pending.actor === user.actor))
      buttons.append(
        button('核对中断操作', () =>
          comment(
            '请先在原执行环境确认进程已停止并核对实际影响。此操作将开启新验证轮次。',
            '确认已停止并核对完毕',
            (reason) =>
              submit({
                type: 'reconcile',
                ...target(w),
                operation: w.pending.id,
                reason,
                confirmedStopped: true,
              }),
          ),
        ),
      );
  }
  if (!w.archived && !w.pending) {
    const preview = w.previewUpdate ? w.previewUpdate.url : content?.preview;
    if (preview) {
      const a = link(
        w.previewUpdate ? '打开更新后的预览 ↗' : '打开声明的预览 ↗',
        preview,
        'btn main',
      );
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      buttons.append(a);
      first.append(
        sub(
          w.previewUpdate
            ? '入口由 ' +
                w.previewUpdate.by +
                ' 在记录 #' +
                w.previewUpdate.event +
                ' 更新。请核对实际运行版本。'
            : '预览地址来自交付者。请核对地址与当前版本，预览入口本身不能证明实际运行状态。',
        ),
        text(preview),
      );
    } else if (w.previewUpdate) {
      first.append(
        sub('预览入口已由 ' + w.previewUpdate.by + ' 移除。工作记录 #' + w.previewUpdate.event),
      );
    }
    if (
      user.team &&
      (has('owner') || (w.createdBy === user.actor && has('contributor')) || r.mayReview)
    )
      secondary.append(button('交接审阅', () => transfer(w)));
    if (!w.assigned && canCheck && user.actor !== w.goal.executor)
      buttons.append(button('认领审阅', () => editWork(w, { type: 'claim' })));
    if (!limited && r.mayReview && content && !w.goal.pendingRule) {
      (r.accepted || (delivery && r.cells.some(needsExperience)) ? secondary : buttons).append(
        button('逐项审阅', () => worksheet(r), r.action === 'review' ? 'main' : ''),
      );
    }
    if (!limited && canCheck && content && r.cells.some(needsExperience)) {
      const grouped = new Map();
      for (const c of r.cells.filter(needsExperience))
        grouped.set(c.combination, (grouped.get(c.combination) ?? 0) + 1);
      const together =
        !live &&
        r.complete &&
        w.candidate &&
        !w.pending &&
        !w.archived &&
        !w.goal.pendingRule &&
        [...grouped.values()].some((n) => n >= 2);
      if (together)
        buttons.append(
          button(
            '一起记录体验',
            () => {
              requireReceipt();
              experienceSession(r, {
                el,
                h,
                text,
                sub,
                tag,
                field,
                popup,
                operators,
                needsExperience,
                keyOf,
                target,
                submit,
                sha256,
                categories,
                button,
                actions,
              });
            },
            'main',
          ),
        );
      buttons.append(
        button(
          '查看待体验项',
          () => {
            const row = document.querySelector('[data-pending]');
            row?.scrollIntoView();
            row?.querySelector('button')?.focus();
          },
          together ? 'ghost' : 'main',
        ),
      );
    }
    if (exec && !limited)
      (r.accepted || delivery ? secondary : buttons).append(
        button(content ? '交付新版本' : '交付成果', () => upload(w), content ? '' : 'main'),
      );
    if (exec && limited && !live && !w.candidate && !w.goal.pendingRule && replyMatches)
      buttons.append(
        button(w.reply ? '更新答复' : replyLabel(scope), () =>
          replyToWork(w, version, route, r.answer),
        ),
      );
    if (owner && w.goal.pendingRule)
      buttons.prepend(button('决定规则', () => editGoal(w.goal, null, w), 'main'));
    if (owner)
      secondary.append(
        button('修改目标', () => editGoal(w.goal, null, w)),
        button('依据文档修订', () => composer(w)),
      );
    if (
      content &&
      !limited &&
      (has('verifier') || has('reviewer')) &&
      (!w.goal.independent || user.actor !== w.author)
    )
      secondary.append(
        button('重新准备预览', () => renewPreview(w, preview)),
        button('重新验证', () =>
          comment('开始新的验证轮次，原记录保留在历史中', '开始新一轮', (reason) =>
            submit({ type: 'restart', ...target(w), reason }),
          ),
        ),
      );
  }
  if (owner && !w.pending)
    secondary.append(
      button(
        w.archived ? '重新打开' : '归档',
        () =>
          comment(
            w.archived ? '重新打开工作' : '归档工作',
            w.archived ? '打开' : '归档',
            (reason) =>
              editWork(w, {
                type: w.archived ? 'reopen' : 'archive',
                reason,
              }),
          ),
        'ghost',
      ),
    );
  buttons.append(button('刷新', refresh, 'ghost'));
  if (r.accepted) buttons.append(link('回到我的工作', '#home', 'btn main'));
  const more = el(
    'details',
    el('summary', '工作信息与更多操作'),
    sub('工作 ' + w.work + ' · 更新于 ' + date(w.updatedAt)),
    secondary,
  );
  if (!live && user.localContext && !user.team) pinControl(continuity(version), w, more, user);
  if (!live) {
    const guided =
      exec &&
      (!delivery || limited) &&
      !content &&
      !w.reply &&
      !w.pending &&
      !w.archived &&
      !w.goal.pendingRule;
    const builder = button(
      scope.explain
        ? '解释和补丁交接说明'
        : scope.outcome === 'patch'
          ? '补丁交接说明'
          : limited
            ? '调查交接说明'
            : '开发交接说明',
      () => showHandoff(w, 'builder', version),
      guided ? 'main' : '',
    );
    const reviewer = button('复验交接说明', () => showHandoff(w, 'reviewer', version));
    if (w.archived || w.pending) secondary.append(builder, reviewer);
    else if (content) {
      buttons.append(reviewer);
      if (!user.team && user.canPrepareShare) {
        buttons.append(
          button('交给团队复验', () =>
            shareDialog(r, {
              el,
              h,
              text,
              sub,
              field,
              popup,
              button,
              actions,
              api,
              uid,
              categories,
            }),
          ),
        );
      }
      secondary.append(builder);
    } else {
      if (guided) {
        guidance = sub(
          limited
            ? '把说明带回原会话继续。收到结果后在这里交回答复，无需提交构建清单。'
            : '把说明交给原会话，收到成果后在这里核对并交付。',
        );
        builderButton = builder;
        first.append(guidance);
        buttons.firstElementChild?.classList.remove('main');
        buttons.prepend(builder);
      } else buttons.append(builder);
      secondary.append(reviewer);
    }
  }
  if (w.pending) buttons.dataset.reconcile = 'true';
  if (recovery) first.append(recovery);
  if (delivery && !content) first.append(delivery);
  first.append(buttons);
  if (delivery && content) first.append(delivery);
  first.append(more);
  main.replaceChildren(link('← 返回工作区', '#home'), first);
  if (content)
    main.append(
      card(
        line(el('h2', content.label), tag('观察轮次 ' + w.window)),
        text(content.summary),
        details('来源、配置与制品', { id: w.candidate, ...content }),
        actions(
          link('本版固定链接', permalink(w, r.evidence), 'btn'),
          button(
            user.team ? '复制团队链接' : '复制本机链接',
            async () => {
              await navigator.clipboard.writeText(
                location.origin + location.pathname + permalink(w, r.evidence),
              );
              note(
                user.team
                  ? '已复制本版链接。打开时需要项目权限。'
                  : '仅能在本机服务开启期间使用，请勿发送给他人。',
              );
            },
            'ghost',
          ),
        ),
        sub(
          user.team
            ? '链接不含凭证。打开者需要访问服务和项目的权限。工作或证据变动后只能查看原始清单与版本差异。'
            : '仅限本机服务开启期间使用。请勿转发本机地址。工作或证据变动后只能查看原始清单与版本差异。',
        ),
      ),
    );
  // pinnedView enters this view only when both the edition and evidence still match.
  if (user.team && w.project === user.project && w.work === id) {
    const account = user;
    const route = location.hash;
    const { panel, combined } = artifactPanel(r, {
      user,
      target: target(w),
      h,
      date,
      button,
      field,
      popup,
      api,
      sha256,
      submit,
      requireReceipt,
      active: () =>
        user === account &&
        version === revision &&
        (route === location.hash || location.hash === '#main'),
    });
    if (combined && !limited) {
      const section = r.accepted ? secondary : buttons;
      section.prepend(combined);
    }
    if (panel) main.append(panel);
  }
  if (r.issues.length) {
    const list = card(el('h2', '反馈与复验'));
    const incoming = location.hash === '#incoming/' + id;
    const mine = (q) =>
      (incoming ? w.goal.executor === user.actor : q.reporter === user.actor) && !q.resolved;
    const fromInbox = incoming || location.hash === '#reported/' + id;
    const reports = fromInbox
      ? [...r.issues.filter(mine), ...r.issues.filter((q) => !mine(q))]
      : r.issues;
    if (fromInbox) {
      const count = reports.filter(mine).length;
      list.append(
        line(
          text(
            incoming
              ? count
                ? '收到 ' + count + ' 条未结反馈'
                : '请核对最新的执行人和处理记录。'
              : count
                ? '我还有 ' + count + ' 条反馈未解决'
                : '我的反馈已处理，请核对最新记录。',
          ),
          incoming ? link('返回收到的反馈', '#incoming') : link('返回我的反馈', '#reported'),
        ),
      );
    }
    for (const q of reports) {
      const row = h(
        'div',
        'entry',
        line(
          el('h3', q.description),
          tag(
            q.resolved?.kind === 'verified' ? '已复验' : q.resolved ? '已撤回' : '待复验',
            q.resolved?.kind === 'verified' ? 'good' : 'warn',
          ),
        ),
        sub(
          q.reporter +
            ' · 目标 r' +
            q.rev +
            ' · 来源版本 ' +
            q.candidate.slice(0, 12) +
            ' · ' +
            date(q.openedAt),
        ),
      );
      row.dataset.feedbackId = q.id;
      if (fromInbox && mine(q)) {
        row.dataset.reported = 'true';
        row.tabIndex = -1;
        row.prepend(
          caption(
            !w.candidate
              ? limited
                ? '本轮未交付新版本'
                : '等待交付'
              : q.candidate === w.candidate
                ? '当前仍是提报时的版本'
                : '已有不同版本，请核对是否解决',
          ),
        );
      }
      const c = r.cells.find((c) => c.check === q.check && c.combination === q.combination);
      // Open issues retain the same criterion and consumer across revisions.
      // A closed issue's old identifiers may now point to unrelated behavior.
      if (c && (!q.resolved || q.rev === w.rev)) row.append(feedbackScope(w, c));
      else
        row.append(sub('原检查 ' + q.check + ' · 原组合 ' + q.combination + ' · 详见原修订记录'));
      if (q.reproduction) row.append(reproductionView(q.reproduction));
      if (
        !live &&
        exec &&
        r.complete &&
        !q.resolved &&
        !w.pending &&
        !w.archived &&
        !w.goal.pendingRule
      )
        row.append(
          actions(button('按这条反馈继续', () => showHandoff(w, 'builder', version, q))),
          sub('核对本条复现步骤和原版本后再转交。不会发送、执行或关闭反馈。'),
        );
      if (q.resolved) {
        row.dataset.retest = q.resolved.kind;
        row.append(
          sub(
            '处理版本 ' +
              q.resolved.on.slice(0, 12) +
              ' · ' +
              q.resolved.by +
              ' · ' +
              q.resolved.reason,
          ),
        );
        if (q.resolved.kind === 'verified') {
          row.append(retestRecord(w, q));
          if (canManageRegressions() && q.resolved.on !== q.candidate)
            row.append(actions(button('准备回归建议', () => prepareRegression(w, q, row))));
        }
      } else feedbackRetest(row, r, q, c);
      row.dataset.workEdit = 'true';
      list.append(row);
    }
    main.append(list);
  }
  const checks = limited
    ? el('details', el('summary', '待核对的预期行为 · 未启动验证'))
    : card(el('h2', '逐项结果'));
  for (const c of r.cells) {
    const item = c.criterion,
      g = w.goal.combinations.find((v) => v.id === c.combination);
    const row = h(
      'section',
      'entry',
      line(
        el('h3', item.when),
        tag(stateLabels[c.state], c.state === 'pass' ? 'good' : c.state === 'unknown' ? '' : 'bad'),
      ),
      text('预期　' + item.expect),
      sub(
        [
          c.check,
          limited && item.category === 'required' ? '预期行为' : categories[item.category],
          item.method === 'review' ? '体验记录' : checkTypes[item.method],
          g.environment,
          g.consumer,
          g.data,
        ].join(' · '),
      ),
    );
    if (needsExperience(c)) row.dataset.pending = '';
    row.append(...cellObservations(c));
    // A stopped button sequence can explain a gap but cannot stand in for
    // an observation of this build. Never surface a past version's failure.
    if (!user.team && c.state === 'unknown' && c.check.startsWith('web-path-')) {
      const gap = c.excluded
        .filter(
          ({ fact, reason }) =>
            reason === 'wrong-components' &&
            fact.outcome === 'unknown' &&
            fact.method === 'automated' &&
            fact.candidate === w.candidate &&
            fact.rev === w.rev &&
            fact.window === w.window,
        )
        .at(-1)?.fact;
      if (gap)
        row.append(
          text(
            (user.delivery?.sitePaths?.some(
              (path, i) => c.check === 'web-path-' + (i + 1) && path.expanded,
            )
              ? '详情复验未能确认本版结果。'
              : '按钮复验未能确认本版结果。') + gap.actual,
            'warning',
          ),
        );
    }
    if (c.excluded.length)
      row.append(
        text(
          '有 ' +
            c.excluded.length +
            ' 项不适用　' +
            [...new Set(c.excluded.map((f) => f.reason))].join('、'),
          'warning',
        ),
      );
    if (c.opinion)
      row.append(
        text((c.opinion.stance === 'accept' ? '已接受' : '需修改') + '　' + c.opinion.reason),
      );
    if (!limited && content && !w.archived && !w.pending) {
      const buttons = actions();
      if (item.method === 'review' && canCheck)
        buttons.append(button('记录体验', () => manual(w, c)));
      if (has('contributor') || has('reviewer') || has('verifier'))
        buttons.append(button('反馈问题', () => feedback(w, c)));
      if (buttons.childNodes.length) row.append(buttons);
    }
    row.append(details('查看依据与适用范围', c));
    checks.append(row);
  }
  main.append(limited ? card(checks) : checks);
  if (!user.team && user.library) {
    const panel = el('details', el('summary', '为本次工作选择能力'));
    panel.dataset.workEdit = 'true';
    panel.ontoggle = () => {
      if (panel.open && panel.childNodes.length === 1) selectionPanel(panel, w).catch(showError);
    };
    main.append(card(panel));
  }
  const log = card(el('h2', '工作历史'));
  log.append(button('读取变更记录', () => history(w, log)));
  main.append(log);
  monitorResult(r, version, first);
  if (delivery) localDelivery(delivery, r, version, owner);
  if (recovery)
    readHistory(recovery, continuity(version), w, user, (busy) => {
      if (guidance) guidance.hidden = busy;
      builderButton?.classList.toggle('main', !busy);
    });
}
function toolsView() {
  const box = card(el('h2', '可用能力'));
  main.replaceChildren(
    el('h1', '工程与能力'),
    box,
    card(
      el('h2', '在工作现场查找'),
      sub('在原工程目录执行。分析只读，结果由你决定是否采用。'),
      el(
        'pre',
        'clinx assess "描述目标" --root .\nclinx context help\nclinx skills list\nclinx skills suggest "任务关键词"',
      ),
    ),
    card(
      el('h2', '明确范围后再运行'),
      text(
        user.delivery && !user.team
          ? '已启用本机交付。可在工作目标中加入项目验证项，再从工作详情核对和授权。'
          : '检查候选来源，先预览计划，确认后才运行。这里不会代你启动本机命令。',
      ),
      el(
        'pre',
        'clinx capture --root . --file build.json --json\nclinx probe --file plan.json\nclinx execution help\nclinx evaluate help',
      ),
    ),
    card(el('h2', '当前身份'), details('查看所在项目与角色', user)),
  );
  catalog(box).catch(showError);
}
async function refresh() {
  stopMonitoring();
  const version = ++revision;
  const loading = h('p', 'card reading', '正在读取工作区，请稍候。');
  loading.setAttribute('role', 'status');
  const slow = setTimeout(() => {
    if (version === revision && !modal.open && !main.querySelector('.pending'))
      main.prepend(loading);
  }, 800);
  try {
    if (!sessionStorage.getItem('access')) return logout();
    const principal = await api('me');
    if (version !== revision) return;
    user = principal;
    watchExpiry();
    if (!user) return;
    const [route, id] = location.hash.slice(1).split('/');
    const view = route || 'home';
    if (modal.open) modal.close();
    navigation(view);
    if (view === 'version') await pinnedView(location.hash.slice(1).split('/').slice(1), version);
    else if (['work', 'reported', 'incoming'].includes(view) && id) await resultView(id, version);
    else if (view === 'tools') toolsView();
    else
      await listView(
        ['home', 'incoming', 'reported', 'mine', 'unassigned', 'archive'].includes(view)
          ? view
          : 'home',
        version,
      );
    if (version !== revision) return;
    pendingBar();
    if (view === 'home' && (modal.open || main.contains(document.activeElement))) return;
    if (['incoming', 'reported'].includes(view) && id && !pendingForUser()) {
      const target = main.querySelector('[data-reported]');
      if (target) {
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'start' });
        return;
      }
    }
    main.focus();
    scrollTo(0, 0);
  } catch (e) {
    if (version === revision) {
      if (projectNotice(e)) return showError(e);
      main.replaceChildren();
      showError(e);
      if (version === revision) {
        main.append(button('重新读取工作区', refresh));
        pendingBar();
      }
    }
  } finally {
    clearTimeout(slow);
    loading.remove();
  }
}
window.addEventListener('hashchange', () => {
  readPrivateLink(true);
  if (location.hash === '#main') main.focus();
  else refresh();
});
setInterval(async () => {
  if (!user?.team || document.hidden) return;
  try {
    await api('me');
  } catch (error) {
    if (error.status === 401 || error.status === 403) showError(error);
  }
}, 15000);
window.addEventListener('offline', () => evidenceMonitor?.offline());
window.addEventListener('online', () => evidenceMonitor?.check());
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  if (evidenceMonitor?.active()) void evidenceMonitor.check();
  else if (!modal.open && !main.querySelector('form')) void refresh();
});
document.addEventListener('visibilitychange', async () => {
  if (!document.hidden) {
    watchExpiry();
    void evidenceMonitor?.check();
  }
  if (!document.hidden && user) {
    const version = revision;
    try {
      await api('me');
    } catch (e) {
      if (version === revision) showError(e);
    }
  }
});
refresh();

function skillRestriction(reason) {
  const reasons = {
    declined: '已拒绝',
    withdrawn: '已撤回',
    expired: '已过期',
    'outside-project': '不适用于当前项目',
    'excluded-context': '与本次目标的排除条件匹配',
    'missing-permission': '缺少所需权限',
  };
  return reason?.startsWith('withdrawn: ')
    ? '已撤回 · ' + reason.slice(11)
    : reasons[reason] || reason;
}
function skillPurpose(item) {
  if (item.source === 'builtin' && item.name === 'clinx-delivery')
    return '交付或修复用户可见的功能，用反例检查实现，并从真实使用方复验。';
  if (item.source === 'builtin' && item.name === 'clinx-knowledge')
    return '定位陌生工程里的问题，解释行为差异，把反复出现的问题整理成可复用的经验。';
  return item.description;
}
function skillCard(item) {
  return h(
    'div',
    'entry',
    line(
      el('h3', item.name),
      tag(skillRestriction(item.restriction) || item.version, item.restriction ? 'warn' : ''),
    ),
    text(skillPurpose(item)),
    sub(item.owner + '　·　' + item.ref),
    details('适用范围与文件', item),
  );
}
async function selectionPanel(box, w) {
  const lookup = { work: w.work, rev: w.rev };
  const result = await api('library/current', lookup);
  const body = el('div');
  if (result.status) {
    body.append(
      text(
        result.status.available
          ? '已锁定版本。交付前仍需核对是否带入。'
          : '本轮有能力暂不可用。请核对下方原因，也可不带入这些内容继续工作。',
      ),
      sub(
        result.status.collecting
          ? '只显示已有记录，选择版本不会自动采集。'
          : '本轮已停止接收新观察，原有记录仍保留。',
      ),
      el('details', el('summary', '命令行交付计划的 skillTask 标识'), el('pre', result.task)),
    );
    for (const item of result.status.selected) {
      const { activity: a, ...descriptor } = item;
      const card = skillCard(descriptor);
      card.append(
        text(
          a.adapterRead
            ? '适配器观察到 ' + a.adapterRead + ' 次读取'
            : a.adapterVisible
              ? '适配器观察到可见，是否读取未知'
              : '宿主是否读取仍未知',
        ),
        sub('自报可见 ' + a.reportedVisible + ' 次 · 自报读取 ' + a.reportedRead + ' 次'),
        sub(
          a.used || a.unused
            ? '自报使用 ' + a.used + ' 次 · 自报未用 ' + a.unused + ' 次'
            : '尚无是否使用的自报',
        ),
        sub('行动符合 ' + a.aligned + ' 条 · 对照记录 ' + a.comparisons + ' 条 · 增益未评测'),
      );
      body.append(card);
    }
    body.append(actions(button('刷新能力记录', () => selectionPanel(box, w))));
  } else {
    body.append(sub('勾选适用内容，再核对本次目标要使用的版本。锁定只保存选择，不会写入宿主。'));
    const { items } = result;
    if (result.outcome === 'abstained')
      body.append(sub('没有足够依据自动推荐。可自行核对适用范围，也可直接继续工作。'));
    const picks = [];
    for (const item of items) {
      const node = el('input');
      node.type = 'checkbox';
      node.disabled = Boolean(item.restriction);
      const suggested = result.suggestions.find((s) => s.ref === item.ref);
      const title = el('label', node, item.ref);
      body.append(
        title,
        sub(
          suggested
            ? '符合触发词　' + suggested.matched.join('、')
            : item.restriction
              ? '暂不可选　' + skillRestriction(item.restriction)
              : skillPurpose(item),
        ),
      );
      picks.push({ node, item });
    }
    body.append(
      actions(
        button('预览选择', async () => {
          const refs = picks.filter((p) => p.node.checked).map((p) => p.item.ref);
          if (!refs.length) throw Error('请选择一个或多个适用能力。');
          const preview = await api('library/preview', { ...lookup, refs });
          popup(
            '确认本轮能力版本',
            [...preview.selected.map(skillCard), details('选择依据与跳过项', preview)],
            '锁定这些版本',
            async () => {
              await api('library/lock', { ...lookup, refs, approval: preview.previewDigest });
              await selectionPanel(box, w);
            },
          );
        }),
      ),
    );
  }
  box.replaceChildren(el('summary', '本轮使用的能力'), body);
}
async function catalog(box) {
  const { items, personal } = await api('library/list', {});
  const list = el('div');
  const render = (rows) => list.replaceChildren(...rows.map(skillCard));
  if (personal) {
    const q = field('输入工作内容，检查适用能力', '', { max: 2000 });
    const explain = sub('仅推荐通过范围检查的条目。进入具体工作才能锁定版本。');
    box.append(
      q.wrap,
      actions(
        button(
          '查找',
          async () => {
            if (!q.read()) return;
            const found = await api('library/search', q.read());
            render(items.filter((i) => found.suggestions.some((s) => s.ref === i.ref)));
            explain.textContent = found.suggestions.length
              ? '符合条件 ' + found.suggestions.length + ' 项'
              : '没有足够依据推荐。请核对范围、版本，或换一个具体关键词。';
          },
          'main',
        ),
        button('全部可见条目', () => {
          render(items);
          explain.textContent = '当前可见 ' + items.length + ' 项';
        }),
      ),
      explain,
    );
  } else box.append(sub('团队页面只列出随包分发的方法。个人工作目录和选择不会上传。'));
  box.append(list);
  render(items);
}
