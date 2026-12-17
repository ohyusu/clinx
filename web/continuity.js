import { activeRecords } from './return.js';

export function projectNotice(error) {
  if (error?.status !== 409) return;
  const reason =
    error.code === 'PROJECT_CHANGED'
      ? '本机项目关联已变化。'
      : error.code === 'SOURCE_CHANGED'
        ? '所选工程目录已变化或不可用。'
        : '';
  if (reason) return reason + '请先复制保留当前输入，核对项目和工程目录后重新启动本机工作区。';
}

// Local notes are opt-in and isolated by the server. On a failed write, read
// again to reconcile the version. Never retry, edit a goal or navigate on success.
function notebook(ui, changed) {
  const { api, active, showError, h, button } = ui;
  const controls = h('fieldset', 'continuity-controls');
  const message = h('div', 'continuity-status sub');
  message.role = 'status';
  let busy = false;
  function unavailable(error) {
    const notice = projectNotice(error);
    if (!notice) return false;
    changed(null);
    message.textContent = notice;
    return true;
  }
  async function request(path = 'notes', body, success) {
    if (!active()) return;
    if (busy) {
      if (body) message.textContent = '上次操作仍在处理中。请等结果返回后再试。';
      return;
    }
    busy = true;
    controls.disabled = true;
    message.textContent = body ? '正在保存…' : '';
    try {
      const data = await api(path, body);
      if (!active()) return;
      changed(data);
      message.textContent = success || '';
    } catch (err) {
      if (!active()) return;
      if (unavailable(err)) return;
      if (err.staleSession || [401, 403].includes(err.status)) return showError(err);
      if (body) {
        try {
          const data = await api('notes');
          if (!active()) return;
          changed(data);
          message.textContent =
            err.status === 409
              ? path === 'notes/pin'
                ? '工作或固定记录已变化，请刷新工作并核对后再试。'
                : '记录已变化，已重新读取。请先核对，当前输入已保留。'
              : '没有确认刚才的操作。已重新读取，请核对本机记录。';
          return;
        } catch (e) {
          if (!active()) return;
          if (unavailable(e)) return;
          if (e.staleSession || [401, 403].includes(e.status)) return showError(e);
        }
      }
      changed(null);
      message.replaceChildren(
        '暂时无法读取本机记录，当前输入已保留。',
        button('重新读取本机记录', () => request(), 'ghost'),
      );
    } finally {
      controls.disabled = false;
      busy = false;
    }
  }
  return {
    message,
    controls,
    load: () => request(),
    write: (name, expected, data, notice) =>
      request('notes/' + name, { expected, ...data }, notice),
  };
}

export function projectScope(context, { el, sub }) {
  const { roots, bound } = context;
  if (!roots.length) return sub('本次未选择工程，可以直接描述目标。');
  const scope = el(
    'details',
    el(
      'summary',
      (bound ? '已关联工程' : '本次工程') +
        ' · ' +
        roots[0].name +
        (roots.length > 1 ? ' 等 ' + roots.length + ' 个' : ''),
    ),
    ...roots.map((root) => sub(root.name + ' · ' + root.id)),
    sub('查看建议时静态读取这些工程，不运行命令。'),
  );
  scope.className = 'project-scope';
  return scope;
}

function reopenWork({ el, sub, button }, work, user) {
  const panel = el('details', el('summary', '下次直接打开这项工作'));
  if (!user.localContext.bound) {
    panel.append(sub('本次未关联本机工程。可用 clinx project help 查看关联工程的方法。'));
    return panel;
  }
  const project =
    /^clinx serve --project ([A-Za-z0-9][A-Za-z0-9_.-]{0,95}) --binding [a-f0-9]{64}$/.exec(
      user.reopen,
    )?.[1];
  if (project !== user.project || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(work)) {
    panel.append(sub('无法生成重开命令，请用 clinx project list 核对本机项目。'));
    return panel;
  }
  const command = user.reopen + ' --work ' + work;
  const field = el('textarea');
  field.value = command;
  field.rows = 4;
  field.readOnly = true;
  field.spellcheck = false;
  const status = sub('');
  status.role = 'status';
  panel.append(
    sub(
      '沿用原来的命令入口和本机存储。若之前使用了 --state，请补上 --state 和相同的目录。只打开已有工作，无需重新执行任务。',
    ),
    el('label', el('span', '重开命令'), field),
    button(
      '复制重开命令',
      async () => {
        try {
          await navigator.clipboard.writeText(command);
          status.textContent = '已复制重开命令。';
        } catch {
          field.focus();
          field.select();
          status.textContent = '已选中命令，请手动复制。';
        }
      },
      'ghost',
    ),
    status,
  );
  return panel;
}

export function pinControl(ui, w, container, user) {
  const { button, popup, sub, el } = ui;
  const book = notebook(ui, (data) => {
    slot.replaceChildren();
    if (!data) return;
    const { pin, pinned } = data;
    const selected = pin.work === w.work;
    if (w.archived && !selected) return;
    const save = () =>
      book.write(
        'pin',
        pin.version,
        selected ? { work: null, seq: null } : { work: w.work, seq: w.seq },
        selected ? '已取消首页固定。' : '已固定到本机首页。再次打开时核对最新进度。',
      );
    slot.append(
      button(
        selected ? '取消固定' : '固定到首页',
        () => {
          if (selected || !pin.work) return save();
          popup(
            '更换首页固定的工作',
            [
              sub('当前固定的是「' + (pinned?.goal.title || pin.work) + '」。'),
              el('p', '改为「' + w.goal.title + '」后，原工作仍然保留。'),
            ],
            '确认更换',
            save,
          );
        },
        'ghost',
      ),
    );
  });
  const slot = book.controls;
  container.append(slot, book.message, reopenWork(ui, w.work, user));
  container.addEventListener('toggle', () => {
    if (container.open) void book.load();
  });
}

// A draft is only the user's own typed goal, never an attachment or a generated
// suggestion. Loading notes never populates or replaces the editor by itself.
function drafts(ui, book) {
  const { el, h, button, date, popup, sub } = ui;
  const element = book.controls;
  element.classList.add('draft-controls');
  let saved, input, blocked, fromVersion;
  function render() {
    element.replaceChildren();
    if (!input || !saved) return;
    const { text, version, at } = saved;
    const current = input.value;
    const same = current === text;
    const canSave = !blocked() && !!current.trim() && !same;
    const actions = h('div', 'line');
    function confirm(title, explanation, action, handler) {
      popup(title, [sub(explanation), el('pre', text)], action, () => {
        if (version !== saved?.version || current !== input.value)
          throw Error('内容已有变化，请关闭并重新核对。');
        return handler();
      });
    }
    function restore() {
      if (blocked()) return;
      input.value = text;
      fromVersion = version;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      requestAnimationFrame(() => input.focus());
    }
    if (text !== null) {
      actions.append(sub((same ? '已存为本机草稿' : '本机草稿') + ' · ' + date(at)));
      if (!blocked() && !same)
        actions.append(
          button(
            '继续草稿',
            () =>
              current
                ? confirm(
                    '继续本机草稿',
                    '下方草稿会替换当前尚未保存的输入。',
                    '使用这份草稿',
                    restore,
                  )
                : restore(),
            'ghost',
          ),
        );
      actions.append(
        button(
          '清除草稿',
          () =>
            confirm(
              '清除本机草稿',
              '仅删除下方保存的文字。输入框和已有工作均会保留。',
              '确认清除',
              () => book.write('draft', version, { text: null }, '本机草稿已清除。'),
            ),
          'ghost',
        ),
      );
    }
    if (canSave) {
      const save = async () => {
        if (blocked() || input.value !== current) return;
        await book.write(
          'draft',
          version,
          { text: current },
          '已保存点击时的目标文字。后续修改需要手动更新。',
        );
      };
      const overwrite = text !== null && fromVersion !== version;
      actions.append(
        button(
          text === null ? '保存草稿' : '更新草稿',
          () =>
            overwrite
              ? confirm('更新本机草稿', '确认用当前输入替换下方原草稿。', '确认更新', save)
              : save(),
          'ghost',
        ),
      );
    }
    if (actions.childNodes.length) element.append(actions);
    if (canSave)
      element.append(
        sub(
          text === null
            ? '仅保存目标文字，限本机当前项目和工程。请勿填写凭据。'
            : '当前输入尚未保存。更新后会替换本机草稿。',
        ),
      );
    if (blocked() && (current || text !== null))
      element.append(
        sub('文档和从文档生成的目标不能存为草稿。要使用草稿，请移除材料并清空派生的文字。'),
      );
  }
  return {
    element,
    status: book.message,
    set(next) {
      if (next && input?.value === next.text) fromVersion = next.version;
      saved = next;
      render();
    },
    connect(control, unavailable) {
      input = control;
      blocked = unavailable;
      render();
      return render;
    },
  };
}

const labels = {
  recovery: '核对交付',
  pending: '核对原操作',
  rule: '决定规则',
  incoming: '收到未结反馈',
  reported: '由我提报',
  assigned: '我负责审阅',
};

export function homeDesk(ui, person, exclude) {
  const { active, h, el, sub, tag, line, link, button, api, date, showError } = ui;
  const slot = h('section', 'card desk');
  const panel = el('div');
  const record = h('div', 'desk-pin');
  const attention = new Map();
  const deliveries = new Map();
  let deliveryMore = false,
    deliveryFailed = false,
    request = 0;
  let notes;
  const book =
    person.localContext && !person.team
      ? notebook(ui, (data) => {
          notes = data;
          draft.set(data?.draft);
          render();
        })
      : null;
  const draft = book && drafts(ui, book);
  let more,
    unavailable,
    page = 0;
  function deduplicate() {
    exclude(
      new Set([
        ...deliveries.keys(),
        ...attention.keys(),
        ...(notes?.pinned ? [notes.pinned.work] : []),
      ]),
    );
  }
  function render(expand) {
    const expanded = expand || panel.querySelector('details')?.open;
    const pinned = notes?.pinned;
    const pin = notes?.pin;
    const entries = new Map();
    for (const [id, { work }] of deliveries) {
      const row = attention.get(id);
      entries.set(id, {
        work: row?.work.seq > work.seq ? row.work : work,
        reasons: ['recovery', ...(row?.reasons ?? [])],
      });
    }
    for (const [id, row] of attention) if (!entries.has(id)) entries.set(id, row);
    const pinnedEntry = entries.get(pinned?.work);
    if (pinned) entries.delete(pinned.work);
    panel.replaceChildren();
    record.replaceChildren();
    slot.hidden =
      !deliveryMore && !deliveryFailed && !entries.size && !more && !unavailable && !pin?.work;
    deduplicate();
    if (slot.hidden) return;
    function entry(work, reasons, pinStatus) {
      const route =
        !pinStatus && ['incoming', 'reported'].includes(reasons[0]) ? reasons[0] : 'work';
      const item = link('', '#' + route + '/' + work.work, 'entry');
      item.append(
        line(
          el('h3', work.goal.title),
          pinStatus ? tag(pinStatus, 'good') : null,
          ...reasons.map((r) => tag(labels[r], r === 'pending' || r === 'recovery' ? 'warn' : '')),
        ),
        sub('目标 r' + work.rev + ' · ' + date(work.updatedAt)),
      );
      return item;
    }
    if (pin?.work) {
      const latest = pinned && pinnedEntry?.work.seq > pinned.seq ? pinnedEntry.work : pinned;
      const label = pin.seq === latest?.seq ? '已固定' : '固定后有更新';
      record.append(
        pinned
          ? entry(latest, pinnedEntry?.reasons || [], label)
          : sub('已固定的工作当前不可用，请核对项目和工作状态。'),
        button(
          '取消固定',
          () => book.write('pin', pin.version, { work: null, seq: null }, '已取消首页固定。'),
          'ghost',
        ),
      );
    }
    const rows = [...entries.values()];
    const visible = pinned ? 1 : 2;
    for (const row of rows.slice(0, visible)) panel.append(entry(row.work, row.reasons));
    if (rows.length > visible) {
      const rest = el(
        'details',
        el('summary', '还有 ' + (rows.length - visible) + ' 项工作'),
        ...rows.slice(visible).map((row) => entry(row.work, row.reasons)),
      );
      rest.open = expanded;
      panel.append(rest);
    }
    if (deliveryFailed)
      panel.append(
        sub('未能读全待核对的交付，仍可打开工作查看记录。'),
        button('重读待核对交付', loadDeliveries),
      );
    else if (deliveryMore) panel.append(sub('另有待核对的交付。请从近期工作打开查看。'));
    if (unavailable) panel.append(sub('手头工作未读全，仍可打开近期工作。'));
    else if (more) panel.append(sub('只列出已读取的工作，还有记录待核对。'));
    if (more || unavailable)
      panel.append(button(unavailable ? '重新读取手头工作' : '继续读取手头工作', () => load(more)));
  }
  async function loadDeliveries() {
    const current = ++request;
    try {
      const data = activeRecords(await api('recovery/active'), person);
      if (!active() || current !== request) return;
      deliveries.clear();
      for (const row of data.items) deliveries.set(row.work.work, row);
      deliveryMore = data.more;
      deliveryFailed = false;
    } catch (e) {
      if (!active() || current !== request) return;
      if (e.staleSession || [401, 403].includes(e.status)) return showError(e);
      deliveryFailed = true;
    }
    render();
  }
  async function load(after) {
    const turn = ++page;
    try {
      const data = await api('attention' + (after ? '?after=' + encodeURIComponent(after) : ''));
      if (!active() || turn !== page) return;
      if (!after) attention.clear();
      for (const row of data.items) attention.set(row.work.work, row);
      more = data.next;
      unavailable = false;
    } catch (e) {
      if (!active() || turn !== page) return;
      if (e.staleSession || [401, 403].includes(e.status)) return showError(e);
      unavailable = true;
    }
    render(!!after);
  }
  slot.hidden = true;
  const toolbar = line(el('h2', '手头工作'));
  slot.append(toolbar, record, panel);
  return {
    element: slot,
    toolbar,
    draft,
    deduplicate,
    load: () =>
      Promise.all([
        book?.load(),
        person.attention ? load() : null,
        person.recovery && !person.team ? loadDeliveries() : null,
      ]),
  };
}
