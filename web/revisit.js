// Keep the private link in this tab's memory only. Reload using the original link.
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
const byId = (id) => document.getElementById(id);
const show = (id, visible) => (byId(id).hidden = !visible);
function content(id, value) {
  byId(id).textContent = value;
}
function line(tag, value) {
  const el = document.createElement(tag);
  el.textContent = value;
  return el;
}
function describe(id, items) {
  byId(id).replaceChildren(
    ...items.flatMap(([term, value]) => [line('dt', term), line('dd', value)]),
  );
}

const actions = {
  report: ['反馈问题', '预览反馈', '提交反馈'],
  record: ['登记观察', '预览观察', '提交观察'],
  close: ['关闭反馈', '预览关闭理由', '确认关闭'],
};
const outcomes = { pass: '通过', fail: '未通过', unknown: '无法判断' };
const operators = { human: '真人操作', agent: 'AI 操作', assisted: '人机协作' };
function operatorNote(value) {
  const label = Object.hasOwn(operators, value) ? operators[value] : '未说明';
  return label + '。操作来源仅为本人声明，未经身份核验。';
}
const editing = byId('editor');
let current;
let busy = false;
let draft;
let pending;
let expiry;

function renderReceipts({ receipts, issue, steps, done }) {
  const list = byId('receipt-list');
  list.replaceChildren();
  const visible = Array.isArray(receipts) && receipts.length > 0;
  show('receipts', visible);
  if (!visible) return;
  byId('receipts').open = done !== null;
  content('receipt-label', done === null ? '查看本次回执' : '本次回执');
  for (const receipt of receipts) {
    const { type, event } = receipt;
    const item = document.createElement('section');
    if (type === 'record') {
      item.append(
        line('h2', '审阅记录 #' + event + ' · ' + outcomes[receipt.outcome]),
        line('p', receipt.actual),
        line('p', '操作来源　' + operatorNote(receipt.operator)),
      );
    } else if (type === 'close') {
      item.append(line('h2', '关闭反馈 #' + event), line('p', '关闭理由　' + receipt.reason));
    } else if (type === 'report') {
      item.append(
        line('h2', '反馈问题 #' + event),
        line('p', '操作前　' + receipt.before),
        line('p', '实际结果　' + receipt.after),
      );
    }
    list.append(item);
  }
  if (steps.length) {
    const path = document.createElement('section');
    const sequence = document.createElement('ol');
    sequence.append(...steps.map((s) => line('li', s)));
    path.append(line('h2', '本次操作'), sequence);
    list.append(path);
  }
  if (issue) {
    const source = document.createElement('section');
    source.append(line('h2', '原问题'), line('p', issue.description));
    if (issue.after !== issue.description) source.append(line('p', '上次结果　' + issue.after));
    const original = document.createElement('details');
    const sequence = document.createElement('ol');
    sequence.append(...issue.steps.map((s) => line('li', s)));
    original.append(
      line('summary', '核对原始条件与步骤'),
      line('p', '操作前　' + issue.before),
      sequence,
    );
    source.append(original);
    list.append(source);
  }
}

function render(state) {
  current = state;
  const { issue, view, done, steps } = state;
  byId('main').dataset.version = String(state.version);
  content(
    'identity',
    state.work + '　/　' + state.component + '　·　当前版本 ' + state.candidate.slice(0, 12),
  );
  content('title', state.title);
  content('when', state.when);
  content('expect', state.expect);
  content('expiry', new Date(state.expiresAt).toLocaleString('zh-CN') + ' 到期');
  content('message', done === null ? state.message : '');
  content('done', done);
  show('done', done !== null);
  show('workspace', done === null);
  renderReceipts(state);
  describe('details', [
    ['使用方', state.consumer],
    ['环境', state.environment],
    ['数据', state.data],
    ['视口', state.width + ' × ' + state.height],
    ['当前版本', state.candidate],
    ...(issue ? [['报告版本', issue.candidate]] : []),
    ['文件 SHA-256', state.artifact],
  ]);
  show('original', issue);
  if (issue) {
    content('description', issue.description);
    show('description', issue.description !== issue.after);
    content('previous', '上次结果　' + issue.after);
    describe('conditions', [
      ['操作前', issue.before],
      ['报告版本', issue.candidate.slice(0, 12) + '…（完整标识见“环境与文件”）'],
    ]);
    byId('original-steps').replaceChildren(...issue.steps.map((s) => line('li', s)));
  }
  show('launch', !view);
  byId(view ? 'reset' : 'start').before(byId('restore'));
  show('restore', state.canRestore);
  byId('restore').classList.toggle('primary', !view);
  show('restore-note', state.canRestore);
  byId('start').classList.toggle('primary', !state.canRestore);
  show('stage', !done);
  show('frame', view);
  const interactive = !!view && state.canInteract;
  show('actions', interactive);
  show('sequence', interactive);
  show('refresh', interactive);
  const canPoint = interactive && !done && steps.length < 8;
  show('hint', canPoint);
  byId('image').classList.toggle('actionable', canPoint);
  content('point-note', '');
  show('guide', steps.length < 8);
  byId('controls').replaceChildren();
  byId('image').removeAttribute('src');
  if (view && !done) {
    content('size', state.width + ' × ' + state.height);
    byId('image').width = state.width;
    byId('image').height = state.height;
    byId('image').src = 'data:image/png;base64,' + view.image;
    content('next', state.next ? '原步骤中的下一步　' + state.next : '');
    content('count', '本次已操作 ' + steps.length + ' 步');
    byId('steps').replaceChildren(...steps.map((s) => line('li', s)));
    if (interactive && steps.length < 8) {
      view.controls.forEach((control, index) => {
        const label =
          control.kind === 'checkbox'
            ? (control.checked ? '取消勾选 ' : '勾选 ') + control.name
            : control.kind === 'select'
              ? control.name + ' 从 ' + control.selected + ' 改为 ' + control.option
              : control.name;
        const button = line('button', label);
        button.dataset.index = String(index);
        if (index === state.nextIndex) {
          button.classList.add('primary');
          button.setAttribute('aria-describedby', 'next');
        }
        button.onclick = () => {
          if (state === current) void request({ type: 'click', index });
        };
        // The suggested action must not change the document or tab order.
        byId('controls').append(button);
      });
      if (!view.controls.length)
        byId('controls').append(
          line('p', '当前未找到可操作的按钮、复选框或下拉选项。可更新画面或重新开始。'),
        );
    }
  }
  show('decision', !done && (state.canReport || state.canRecord || state.canClose));
  show('report', state.canReport);
  show('record', state.canRecord);
  show('close', state.canClose);
  byId('record').classList.toggle('primary', !state.canClose);
  show('main', true);
  clearTimeout(expiry);
  checkExpiry();
  if (done && !byId('main').hidden) byId('done').focus();
}

function checkExpiry() {
  const remaining = current.expiresAt - Date.now();
  if (remaining <= 0) {
    editing.close();
    show('main', false);
    byId('image').removeAttribute('src');
    byId('receipt-list').replaceChildren();
    problem('这次访问已到期，请在原工作中核对最新分享。', false);
    return;
  }
  expiry = setTimeout(checkExpiry, Math.min(remaining, 60_000));
}
function problem(message, retry = true) {
  show('problem', true);
  content('error', message);
  show('retry', retry);
  byId('main').inert = true;
  byId('error').focus();
}
async function request(action) {
  if (busy || (action && (current?.done || byId('main').inert))) return;
  busy = true;
  byId('main').setAttribute('aria-busy', 'true');
  const write = action && Object.hasOwn(actions, action.type);
  const version = current?.version;
  show('problem', false);
  content('status', write ? '正在提交，请等待回执…' : '正在读取本次复验…');
  try {
    if (!token) return problem('请使用本机命令提供的完整私有链接打开。', false);
    const response = await fetch(action ? '/api/action' : '/api/state', {
      method: action ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(action ? { 'Content-Type': 'application/json' } : {}),
      },
      body: action ? JSON.stringify({ version, ...action }) : undefined,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
    });
    const data = await response.json();
    if (!response.ok) {
      if (
        [401, 403, 404, 410].includes(response.status) ||
        data.code === 'REVISIT_STALE' ||
        (data.code === 'UNCONFIRMED' && response.status === 409)
      ) {
        clearTimeout(expiry);
        show('main', false);
        byId('image').removeAttribute('src');
        byId('receipt-list').replaceChildren();
        problem(data.message || '本次会话已结束，请回到工作页查看。', false);
        return;
      }
      if (action?.type === 'point' && data.code === 'SCENE_POINT') {
        content('point-note', '这里没有能直接点击的控件。请选择“可用操作”中的按钮。');
        byId('point-note').scrollIntoView({ block: 'nearest' });
        return;
      }
      problem((data.message || '操作未完成。') + ' 请重新读取状态后再决定下一步。');
      return;
    }
    if (!Number.isSafeInteger(data.version)) throw Error();
    byId('main').inert = false;
    if (draft?.version !== data.version || write) draft = null;
    const focused = document.activeElement;
    const previous =
      action?.type === 'click' && byId('controls').contains(focused)
        ? current.view.controls[Number(focused.dataset.index)]
        : null;
    render(data);
    if (!data.done && action) {
      if (action.type === 'start' || action.type === 'restore' || action.type === 'reset') {
        byId('screen').scrollTo(0, 0);
      }
      // Follow the same named control if it is still present. The index
      // may now refer to a different item after a filter or a list update.
      if (previous) {
        const index = data.view?.controls.findIndex(
          (c) =>
            c.kind === previous.kind && c.name === previous.name && c.option === previous.option,
        );
        const target =
          byId('controls').querySelector('[data-index="' + index + '"]') ?? byId('action-title');
        target.focus({ preventScroll: true });
      }
      if (
        !write &&
        !previous &&
        action.type !== 'point' &&
        data.view &&
        matchMedia('(max-width:760px)').matches
      )
        byId('frame').scrollIntoView({ block: 'start' });
      if (write) byId('message').scrollIntoView({ block: 'nearest' });
    }
  } catch {
    problem(
      action
        ? '未收到可靠结果。请重新读取状态并核对原操作，避免重复提交。'
        : '无法读取本机复验。请确认本机命令仍在运行。',
    );
  } finally {
    busy = false;
    content('status', '');
    byId('main').setAttribute('aria-busy', 'false');
  }
}

const scroll = byId('dialog-scroll');
function scrollHint() {
  const remaining = scroll.scrollHeight - scroll.clientHeight;
  content(
    'scroll-hint',
    remaining <= 1 ? '' : scroll.scrollTop < remaining - 1 ? '向下滚动查看更多 ↓' : '已到底部 ↑',
  );
}
const layout = new ResizeObserver(scrollHint);
layout.observe(scroll);
layout.observe(byId('dialog-body'));
scroll.addEventListener('scroll', scrollHint);

function field(name, label, tag, value = '') {
  const item = document.createElement(tag);
  item.name = name;
  item.required = name !== 'operator';
  if (tag === 'select') {
    item.setAttribute('aria-label', label);
    const source = name === 'operator';
    item.add(new Option(source ? '未说明' : '请选择观察结果', ''));
    for (const [key, text] of Object.entries(source ? operators : outcomes))
      item.add(new Option(text, key));
  } else item.maxLength = tag === 'textarea' ? 4000 : 600;
  item.value = value;
  const wrapper = line('label', label);
  wrapper.append(item);
  byId('fields').append(wrapper);
  return item;
}
function prepare(type) {
  if (busy || editing.open) return;
  const [title, preview, confirm] = actions[type];
  const previous = draft?.type === type ? draft : null;
  draft = { type, version: current.version };
  content('editor-title', title);
  content(
    'disclosure',
    {
      report:
        '反馈会分享组件、文件摘要、分享编号、视口、操作前状态、控件名称与状态，以及实际结果。如果步骤中含有敏感内容，请取消提交。',
      record: '将登记文件标识、视口、本次观察与包含画面摘要的核对编号。',
      close: '关闭后将保留原反馈、复验记录和本次理由。',
    }[type],
  );
  content('submit', preview);
  content('confirm', confirm);
  byId('fields').replaceChildren();
  if (type === 'report') {
    field('before', '操作前的状态', 'input', previous?.before);
    field('after', '实际结果', 'input', previous?.after);
  } else if (type === 'record') {
    field('outcome', '观察结果', 'select', previous?.outcome);
    field('actual', '实际观察', 'textarea', previous?.actual);
    field('operator', '操作来源', 'select', previous?.operator);
    byId('fields').append(line('p', '操作来源可以不填。所选来源仅为本人声明，未经身份核验。'));
  } else {
    const reason = field('reason', '理由与依据', 'textarea', previous?.reason);
    const reference = '引用观察 #' + current.observation.event;
    const cite = line('button', reference);
    cite.id = 'cite';
    cite.type = 'button';
    const status = line('span', '');
    status.setAttribute('role', 'status');
    cite.onclick = () => {
      if (reason.value.length) {
        status.textContent = '已保留现有文字。若要自动填入引用，请先清空理由。';
      } else {
        reason.value = reference + ' 作为本次按原步骤复验的依据。';
        status.textContent = '已填入，可继续编辑。';
      }
      reason.focus();
    };
    reason.oninput = () => {
      status.textContent = '';
    };
    byId('fields').append(cite, status);
    const confirm = document.createElement('input');
    confirm.type = 'checkbox';
    confirm.name = 'confirmed';
    confirm.required = true;
    const wrapper = document.createElement('label');
    wrapper.append(confirm, '已按原步骤在当前版本复验并确认问题解决');
    byId('fields').append(wrapper);
  }
  edit();
  editing.showModal();
  scroll.scrollTop = 0;
  scrollHint();
}
function edit() {
  pending = null;
  for (const id of ['fields', 'submit']) show(id, true);
  for (const id of ['preview', 'edit', 'confirm']) show(id, false);
  content('invalid', '');
  if (editing.open) byId('fields').querySelector('input,textarea,select').focus();
}

byId('entry').onsubmit = (event) => {
  event.preventDefault();
  if (pending || busy) return;
  const { type } = draft;
  const values = {};
  for (const item of byId('fields').querySelectorAll('input,textarea,select')) {
    if (item.type === 'checkbox') continue;
    const value = item.value.trim();
    if (item.name === 'operator' && !value) continue;
    if (
      !value ||
      (type === 'report' && /[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b\u2028\u2029\ufeff]/u.test(value))
    ) {
      content('invalid', '请填写可见文字，操作前和实际结果各用一行纯文字。');
      item.focus();
      byId('invalid').scrollIntoView({ block: 'nearest' });
      return;
    }
    values[item.name] = value;
  }
  const review = [];
  if (type === 'report') review.push(['实际结果', values.after]);
  else if (type === 'record')
    review.push(
      ['实际观察 · ' + outcomes[values.outcome], values.actual],
      ['操作来源', operatorNote(values.operator)],
    );
  else
    review.push(
      ['本次复验 #' + current.observation.event, current.observation.actual],
      ['观察的操作来源', operatorNote(current.observation.operator)],
      ['关闭理由', values.reason],
    );
  const steps = current.steps.map((s, i) => i + 1 + '. ' + s).join('\n');
  review.push([type === 'report' ? '将分享的步骤' : '本次操作', steps], ['预期', current.expect]);
  if (type === 'report') review.push(['操作前', values.before]);
  if (type === 'record')
    review.push(['核对范围', '仅限本机单份 HTML。请确认视口、样本和实际操作足以支持本项判断。']);
  if (current.issue) review.push(['原反馈', current.issue.description]);
  review.push(['操作要求', current.when]);
  describe('review', review);
  byId('proof').open = false;
  describe('technical', [
    ['工作', current.work],
    ['版本', current.candidate],
    ['组件', current.component],
    ['文件 SHA-256', current.artifact],
    ['分享编号', String(current.event)],
    ['视口', current.width + ' × ' + current.height],
  ]);
  content('invalid', '');
  draft = { type, version: draft.version, ...values };
  pending = { type, ...values };
  for (const id of ['fields', 'submit']) show(id, false);
  for (const id of ['preview', 'edit', 'confirm']) show(id, true);
  scroll.focus({ preventScroll: true });
  scroll.scrollTop = 0;
  scrollHint();
};
byId('confirm').onclick = () => {
  if (!pending || draft.version !== current.version || busy) return;
  const action = pending;
  pending = null;
  editing.close();
  void request(action);
};
// Client coordinates and the rendered image bounds share a coordinate space
// even after scrolling the screen, resizing it, or toggling original size.
byId('image').onclick = (event) => {
  const image = event.currentTarget;
  if (
    busy ||
    event.button !== 0 ||
    !current?.canInteract ||
    !current.view ||
    current.done ||
    current.steps.length >= 8 ||
    !image.complete ||
    !image.naturalWidth
  )
    return;
  const rect = image.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const x = ((event.clientX - rect.left) * current.width) / rect.width;
  const y = ((event.clientY - rect.top) * current.height) / rect.height;
  if (x < 0 || y < 0 || x >= current.width || y >= current.height) return;
  void request({ type: 'point', x, y });
};
byId('zoom').onclick = () => {
  const zoomed = byId('screen').classList.toggle('original-size');
  byId('zoom').setAttribute('aria-pressed', String(zoomed));
  byId('screen').focus({ preventScroll: true });
};
byId('cancel').onclick = () => editing.close();
byId('edit').onclick = edit;
byId('retry').onclick = () => request();
for (const type of ['start', 'restore', 'reset', 'refresh'])
  byId(type).onclick = () => request({ type });
for (const type of Object.keys(actions)) byId(type).onclick = () => prepare(type);
void request();
