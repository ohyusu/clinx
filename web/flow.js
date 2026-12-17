// Only names and indices from the recorded page can select an operation.
// Re-opening or changing a trial never repeats browser actions automatically.
const nonempty = (v) => typeof v === 'string' && v.trim().length > 0;
const list = (v) => Array.isArray(v) && v.length > 0;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function ensure(valid, message = '回执与本次核对不一致，请关闭后重新核对。') {
  if (!valid) throw Error(message);
}
function checkFiles(data) {
  ensure(
    nonempty(data?.ticket) &&
      Number.isSafeInteger(data.expires) &&
      nonempty(data.root) &&
      nonempty(data.service) &&
      data.service !== data.root &&
      list(data.files) &&
      data.files.every(nonempty) &&
      new Set(data.files).size === data.files.length &&
      nonempty(data.config),
  );
  ensure(
    list(data.selects) &&
      list(data.buttons) &&
      data.selects.every(
        (s) => nonempty(s.selector) && list(s.options) && s.options.every((o) => nonempty(o.label)),
      ) &&
      data.buttons.every((b) => nonempty(b.selector) && nonempty(b.label)),
    '请确认页面有可选择的筛选条件和可点击的操作。',
  );
}
function address(o, { h, el, sub }) {
  return h(
    'div',
    'flow-address',
    sub('当前站点'),
    el('code', o.site),
    sub('检查接口'),
    el('code', o.apiPath),
    o.reference ? sub('参考站点') : null,
    o.reference ? el('code', o.reference) : null,
  );
}
function checkbox(label, checked, { el }) {
  const input = el('input');
  input.type = 'checkbox';
  input.checked = checked;
  return { input, wrap: el('label', input, el('span', label)) };
}
function valid(ctx) {
  const { ui, version, goal, source } = ctx;
  ui.requireReceipt();
  ensure(
    ui.current() && ui.version() === version && ui.goal() === goal,
    '需求或工程已变化，请取消后重新核对。',
  );
  ensure(source.expires > Date.now(), '本次核对已过期，请关闭后重新读取页面。');
}
function clock(ctx, { form, submit }) {
  const expires = ctx.source.expires;
  const timer = setTimeout(
    () => {
      if (form.isConnected && ctx.ui.modal.open) {
        submit.dataset.spent = '';
        submit.disabled = true;
        form.querySelector('.error').textContent = '本次核对已过期，请关闭后重新读取页面。';
      }
    },
    Math.max(0, expires - Date.now()),
  );
  ctx.ui.modal.addEventListener('close', () => clearTimeout(timer), { once: true });
}
function locked(form, inputs, ui) {
  const cancel = form
    .querySelector('button[type=submit]')
    .parentElement.querySelector('button[type=button]');
  const prevent = (e) => e.preventDefault();
  ui.modal.addEventListener('cancel', prevent);
  inputs.disabled = cancel.disabled = true;
  return () => {
    ui.modal.removeEventListener('cancel', prevent);
    inputs.disabled = cancel.disabled = false;
  };
}
function fail(err, go, operation) {
  if (err.staleSession || err.status === 401 || err.status === 403) throw err;
  if (err.status >= 400 && err.status < 500 && err.code) {
    if (/STALE|EXPIRED|CHANGED|CONNECTED|SAVE/.test(err.code)) go.dataset.spent = '';
    throw err;
  }
  go.dataset.spent = '';
  throw Error(
    operation === 'try'
      ? '试用结果未确认，操作可能已发生。请核实后再决定是否重新读取。'
      : '接入状态未确认，请刷新查看是否已经接入，不要重复提交。',
  );
}

export function flowPanel(options, ui) {
  const { h, el, sub, text, button, actions, api } = ui;
  const status = sub('');
  status.role = 'status';
  const enter = button(
    '核对页面与接口',
    async () => {
      ui.requireReceipt();
      const ctx = { ui, options, version: ui.version(), goal: ui.goal() };
      status.textContent = '正在打开页面并比对本机文件…';
      try {
        ctx.source = await api('flow/observe', { request: crypto.randomUUID() }, 45000);
        if (!ui.current() || ui.modal.open) return;
        checkFiles(ctx.source);
        valid(ctx);
        choose(ctx);
      } catch (err) {
        if (!ui.current()) return;
        if (!err.status && !ctx.source && !err.staleSession)
          throw Error('没有收到完整的页面记录，浏览器可能已打开。请核实后再操作。');
        throw err;
      } finally {
        status.textContent = '';
      }
    },
    'main',
  );
  return h(
    'section',
    'site-panel flow-panel',
    el('strong', '接入页面和接口工程'),
    address(options, ui),
    text(
      '点击后将用浏览器访问本机页面和接口，发出 GET 请求并运行页面脚本。仅使用可信、可重复操作的隔离环境和可公开展示的合成数据。',
    ),
    sub('浏览器　' + options.browser),
    sub('只识别工程与页面控件，不启动编辑程序，不保存配置。'),
    actions(enter, status),
  );
}
function choose(ctx) {
  const { ui, source: s, options: o, goal } = ctx;
  const { el, h, sub, text, field, popup, api } = ui;
  function fill(f, rows, caption) {
    const labels = rows.map(caption);
    const names = labels.map((_, i) => rows[i].label);
    const matches = names.flatMap((name, i) => (name && goal.includes(name) ? [i] : []));
    f.input.replaceChildren(
      new Option('请选择', ''),
      ...labels.map((v, i) => new Option(v, String(i))),
    );
    f.input.value = labels.length === 1 ? '0' : matches.length === 1 ? String(matches[0]) : '';
  }
  const select = field('筛选控件', '', { options: {} });
  const option = field('筛选选项', '', { options: {} });
  const button = field('触发按钮', '', { options: {} });
  const label = (c) =>
    c.label && c.label !== c.selector ? c.label + '　·　' + c.selector : c.selector;
  fill(select, s.selects, label);
  fill(button, s.buttons, label);
  function update() {
    const rows = s.selects[Number(select.read())]?.options;
    option.input.disabled = !select.read();
    fill(option, option.input.disabled ? [] : rows, (c) =>
      c.label === c.value || !c.value ? c.label : c.label + '　·　' + c.value,
    );
  }
  select.input.onchange = update;
  update();
  const scope = h(
    'fieldset',
    'flow-fields',
    el('legend', '从实际页面选择操作'),
    goal ? text(goal, 'site-intent') : null,
    select.wrap,
    h('div', 'row', option.wrap, button.wrap),
    sub('目标　选择指定选项，再点击按钮。'),
    sub('保护　重新打开页面，不筛选，点击相同按钮。'),
  );
  const status = sub('');
  status.role = 'status';
  const info = h(
    'section',
    'flow-review',
    scope,
    address(o, ui),
    text(
      (o.reference ? '当前站点和参考站点各运行两次。' : '当前站点运行两次。') +
        '会实际操作页面、运行页面脚本并访问接口。仅使用可公开展示、可重复操作的合成数据，勿用真实敏感资料。',
      'warning',
    ),
    h(
      'div',
      'flow-address',
      sub('页面工程'),
      el('code', s.root),
      sub('接口工程 @api'),
      el('code', s.service),
    ),
    sub('核对有效至 ' + new Date(s.expires).toLocaleTimeString('zh-CN')),
    status,
  );
  const choice = popup(
    '选择筛选与翻页操作',
    [info],
    '试用两种操作',
    async (form, go) => {
      valid(ctx);
      ensure(select.read() && option.read() && button.read(), '请选定筛选控件、选项和按钮。');
      const indices = {
        select: Number(select.read()),
        option: Number(option.read()),
        button: Number(button.read()),
      };
      const unlock = locked(form, scope, ui);
      go.textContent = '正在试用…';
      status.textContent = '正在逐次打开页面，读取最终请求、JSON 和可见文字。不会启动编辑程序。';
      try {
        const data = await api(
          'flow/try',
          { ticket: s.ticket, request: crypto.randomUUID(), ...indices },
          85000,
        );
        if (!ui.current() || !form.isConnected || !ui.modal.open) return false;
        valid(ctx);
        ensure(nonempty(data?.trial) && !!data.reference === !!o.reference);
        const operation = s.selects[indices.select].options[indices.option].label;
        const action = s.buttons[indices.button].label;
        review({ ...ctx, operation, action, data });
      } catch (err) {
        if (form.isConnected) fail(err, go, 'try');
      } finally {
        unlock();
        status.textContent = '';
        go.textContent = '试用两种操作';
      }
      return false;
    },
    { focusHeading: true },
  );
  clock(ctx, choice);
}

function validSample(s, path) {
  ensure(
    nonempty(s?.request) &&
      s.request.split('?')[0] === path &&
      s.body &&
      typeof s.body === 'object',
  );
  validTexts(s.texts);
}
function validTexts(texts) {
  ensure(
    list(texts) &&
      texts.length <= 32 &&
      new Set(texts.map((t) => t.selector)).size === texts.length &&
      texts.every(
        (t) =>
          nonempty(t.selector) &&
          list(t.values) &&
          t.values.length <= 40 &&
          t.values.every((v) => nonempty(v) && v.length <= 200),
      ),
  );
}
function resultText(ctx, item, index, reference, checked, change, single = false) {
  const { ui } = ctx;
  const { el, h, sub, button } = ui;
  const { input, wrap } = checkbox(item.selector, checked, ui);
  const expected = reference?.values ?? item.values;
  const values = [];
  const list = el('div');
  const add = button(
    '增加一项',
    () => {
      insert('');
      values.at(-1).input.focus();
      change();
    },
    'ghost',
  );
  function refresh() {
    list.hidden = !input.checked;
    add.hidden = !input.checked || values.length >= 40;
    values.forEach(({ input: control, remove }, i) => {
      control.setAttribute('aria-label', item.selector + ' 预期文字 第 ' + (i + 1) + ' 项');
      control.disabled = !input.checked;
      remove.setAttribute('aria-label', '移除第 ' + (i + 1) + ' 项');
      remove.hidden = values.length === 1;
    });
  }
  function insert(value) {
    const input = el('textarea');
    input.rows = 1;
    input.required = true;
    input.maxLength = 200;
    input.value = value;
    const remove = button(
      '移除',
      () => {
        if (values.length === 1) return;
        const n = values.findIndex((v) => v.input === input);
        values.splice(n, 1);
        row.remove();
        refresh();
        values[Math.min(n, values.length - 1)].input.focus();
        change();
      },
      'ghost',
    );
    const row = h('div', 'flow-value', input, remove);
    values.push({ input, remove });
    list.append(row);
    refresh();
  }
  expected.forEach(insert);
  input.onchange = refresh;
  const block = h(
    'div',
    'flow-output',
    single ? null : wrap,
    sub('当前　' + item.values.join('　·　')),
    reference && !same(reference.values, item.values)
      ? sub('参考　' + reference.values.join('　·　'))
      : null,
    !reference && ctx.options.reference ? sub('参考站点没有同一位置，请自行核对。') : null,
    single ? el('strong', '预期文字') : null,
    list,
    add,
  );
  if (!single) block.dataset.flowSelector = item.selector;
  const read = () => values.map((v) => v.input.value.trim());
  return { block, index, input, read, changed: () => input.checked && !same(read(), item.values) };
}

// Compare only the two approved samples. Raw user edits are validated on
// the server, where duplicate keys and unsafe numeric literals remain intact.
function differences(actual, expected) {
  const rows = [];
  const show = (v) => {
    if (v === undefined) return '缺失';
    const s = JSON.stringify(v);
    return s.length > 54 ? s.slice(0, 52) + '…' : s;
  };
  function visit(a, b, key) {
    if (a === b || rows.length >= 4) return;
    if (
      a &&
      b &&
      typeof a === 'object' &&
      typeof b === 'object' &&
      Array.isArray(a) === Array.isArray(b)
    ) {
      if (Array.isArray(b) && a.length !== b.length) visit(a.length, b.length, key + ' 项数');
      for (const k of Object.keys(b)) {
        visit(
          Object.hasOwn(a, k) ? a[k] : undefined,
          b[k],
          Array.isArray(b) ? key + '[' + k + ']' : key ? key + '.' + k : k,
        );
      }
    } else rows.push((key || 'JSON') + '　' + show(a) + ' → ' + show(b));
  }
  visit(actual, expected, '');
  return rows;
}
function sample(ctx, name, change) {
  const { ui, options, data, operation, action } = ctx;
  const { el, h, text, sub, field } = ui;
  const target = data.target?.[name],
    reference = data.reference?.[name];
  validSample(target, options.apiPath);
  if (options.reference) validSample(reference, options.apiPath);
  const base = reference ?? target;
  const request = field('预期请求', base.request, { max: 500 });
  request.input.spellcheck = false;
  request.input.autocomplete = 'off';
  const json = (sample) => JSON.stringify(sample.body, null, 2);
  const body = field('预期 JSON', json(base), { rows: 6, max: 32768 });
  body.input.autocomplete = 'off';
  body.input.spellcheck = false;
  const original = json(target);
  const baseline = ui.orderedRecord(target.body);
  // Compare structure solely for the unchanged-sample prompt. Never convert
  // edited JSON back to a request body here. The server checks the exact text.
  function matchesBody() {
    if (body.read() === original) return true;
    try {
      const parsed = JSON.parse(body.read(), (_, v) => {
        if (
          typeof v === 'number' &&
          (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))
        )
          throw Error('请核对数值精度。');
        return v;
      });
      return ui.orderedRecord(parsed) === baseline;
    } catch {
      return false;
    }
  }
  const diff = reference ? differences(target.body, reference.body) : [];
  const refs = new Map(reference?.texts.map((t) => [t.selector, t]));
  const candidates = target.texts.map((item, index) => {
    const ref = refs.get(item.selector);
    const differs = ref && !same(ref.values, item.values);
    const useful = item.values.some((v) => /[\p{L}\p{N}]/u.test(v));
    // Distinct list entries and page counters carry more information
    // than a repeated status or decorative text in every row.
    const distinct = new Set(item.values).size;
    let preferred =
      item.values.length > 1 ? (distinct > 1 ? 4 : 1) : /\d/.test(item.values[0]) ? 3 : 2;
    if (differs) preferred = 5;
    if (!useful || (reference && !ref)) preferred = 0;
    return { item, index, ref, preferred };
  });
  const picked = new Set(
    candidates
      .filter((c) => c.preferred > 0)
      .sort((a, b) => b.preferred - a.preferred)
      .slice(0, 3),
  );
  const outputs = candidates.map((c) =>
    resultText(ctx, c.item, c.index, c.ref, picked.has(c), change),
  );
  const title =
    name === 'filtered'
      ? '筛选目标 · ' + operation + ' → ' + action
      : '未筛选保护 · 直接点击' + action;
  const state = el('strong');
  const block = h(
    'section',
    'flow-sample',
    el('h3', title),
    state,
    target.visit
      ? sub(
          '初次加载　' +
            target.visit.initial +
            (target.visit.selection ? '　·　选择时　' + target.visit.selection : ''),
        )
      : null,
    target.retained === false
      ? h('strong', 'warning', '点击后筛选条件已变化，复验会要求保留所选条件。')
      : null,
    sub('当前请求'),
    el('code', target.request),
    reference && base.request !== target.request ? sub('参考请求　' + base.request) : null,
    request.wrap,
    diff.length
      ? h(
          'div',
          'flow-diff',
          el('strong', '当前 JSON → 参考 JSON'),
          ...diff.slice(0, 3).map((line) => el('code', line)),
          diff.length > 3 ? sub('还有其他差异，请核对下方完整内容。') : null,
        )
      : null,
    el('details', el('summary', '查看当前 JSON'), el('pre', original)),
    body.wrap,
    el('strong', '页面最终可见文字'),
    sub('勾选需要验证的位置。下方可改预期值，每项按页面顺序核对。'),
    ...outputs.map((x) => x.block),
  );
  block.dataset.flowSample = name;
  function update() {
    const delta = [];
    if (target.retained === false) delta.push('筛选条件');
    if (request.read() !== target.request) delta.push('请求');
    if (!matchesBody()) delta.push('JSON');
    if (outputs.some((o) => o.changed())) delta.push('页面文字');
    const changed = delta.length > 0;
    state.textContent = changed ? '与当前不同　' + delta.join('、') : '与当前记录一致';
    state.className = changed ? 'flow-changed' : 'flow-unchanged';
    return changed;
  }
  const checked = () => outputs.filter((o) => o.input.checked);
  function read() {
    const texts = checked().map((o) => ({ index: o.index, values: o.read() }));
    return { request: request.read(), bodyText: body.read(), texts };
  }
  return { block, read, update };
}
function review(ctx) {
  const { ui, source: s, options: o, data } = ctx;
  const { el, h, text, sub, api, popup, modal } = ui;
  const checked = checkbox('我已核对筛选和未筛选的预期结果，并确认可写文件上限', false, ui);
  const files = s.files.map((file) => {
    const box = checkbox(file, true, ui);
    box.wrap.dataset.flowFile = file;
    return { ...box, file };
  });
  const goal = sample(ctx, 'filtered', changed);
  const guard = sample(ctx, 'control', changed);
  const outcome = outcomePanel(ctx, changed);
  const unchanged = checkbox('我确认当前筛选结果已正确，仅保存检查', false, ui);
  const tip = text('', 'warning');
  tip.role = 'status';
  const fields = h(
    'fieldset',
    'flow-fields',
    el('legend', '预期结果与接入范围'),
    ctx.goal ? text(ctx.goal, 'site-intent') : null,
    text(
      o.reference
        ? '预期取自参考站点的对应操作，文字按页面位置匹配。请核对差异并订正。'
        : '下方先填入了当前观察。请订正错误请求、JSON 或文字，不能直接把当前故障当作正确结果。',
    ),
    outcome?.element,
    goal.block,
    guard.block,
    h(
      'section',
      'flow-project',
      el('h3', '可写文件上限'),
      sub('主工程'),
      el('code', s.root),
      sub('接口工程 @api'),
      el('code', s.service),
      sub('只选允许改动的文件。接入后可先复现，再根据结果缩小修改范围。'),
      ...files.map((f) => f.wrap),
      sub('固定配置'),
      el('code', s.config),
      sub(o.host === 'command' ? '本机编辑命令' : o.host === 'claude' ? 'Claude Code' : 'Codex'),
      el('code', o.executable + (o.editor ? ' · ' + o.editor : '')),
      o.save ? sub('新建方案') : sub('方案只在本次服务运行期间生效。'),
      o.save ? el('code', o.save) : null,
    ),
    sub(
      '方案包含当前站点地址、操作步骤、请求与预期字段，不保存参考站点地址。后续复现和交付检查会重放两种操作，请始终使用可信隔离环境。仅确认接入，编辑还需另行授权。',
    ),
    sub('核对有效至 ' + new Date(s.expires).toLocaleTimeString('zh-CN')),
    unchanged.wrap,
    checked.wrap,
    tip,
  );
  const writable = () => files.filter((f) => f.input.checked).map((f) => f.file);
  const progress = sub('');
  progress.role = 'status';
  const { form: reviewForm, submit } = popup(
    '核对目标与保护结果',
    [h('section', 'flow-review', fields, progress)],
    '确认接入',
    async (form, go) => {
      valid(ctx);
      ensure(!validate() && checked.input.checked, '请核对两种操作的预期结果和文件权限。');
      const request = {
        ticket: s.ticket,
        trial: data.trial,
        ...outcome?.read(),
        writable: writable(),
        confirmed: true,
        acceptCurrent: unchanged.input.checked,
        filtered: goal.read(),
        control: guard.read(),
      };
      const unlock = locked(form, fields, ui);
      progress.textContent = '正在核对方案与工程版本…';
      let reply;
      try {
        reply = await api('flow/connect', request, 60000);
        const profile = reply?.delivery;
        ensure(
          reply?.ticket === s.ticket &&
            reply.connected === true &&
            reply.saved === !!o.save &&
            profile?.root === s.root &&
            profile.links?.length === 1 &&
            profile.links[0].root === s.service &&
            profile.links[0].id === 'api' &&
            profile.host === o.host &&
            same(profile.writable, request.writable),
        );
      } catch (err) {
        if (form.isConnected) fail(err, go, 'connect');
        return false;
      } finally {
        unlock();
        progress.textContent = '';
      }
      go.dataset.spent = '';
      if (!ui.current() || !form.isConnected || !modal.open) return false;
      ensure(
        ui.version() === ctx.version && ctx.goal === ui.goal(),
        '接入完成，但需求已变化。请刷新后核对已接入的方案。',
      );
      modal.close();
      await ui.connected(reply.delivery);
      return false;
    },
    { focusHeading: true },
  );
  function validate() {
    const filtered = goal.read(),
      control = guard.read();
    const different = goal.update() || outcome?.different();
    guard.update();
    unchanged.wrap.hidden = !!different;
    const issue = outcome?.issue();
    if (issue) return issue;
    if (filtered.request === control.request) return '两种操作的预期请求不能相同。请检查筛选参数。';
    if ([filtered, control].some((x) => x.request.split('?')[0] !== o.apiPath))
      return '预期请求只能使用 ' + o.apiPath + ' 路径及查询参数。';
    if (!filtered.texts.length || !control.texts.length) return '每种操作至少勾选一项页面结果。';
    if (!writable().length) return '请至少保留一个可写文件。';
    if (!different && !unchanged.input.checked)
      return '当前筛选结果还未订正。如已正确，请明确确认。';
    return '';
  }
  function changed(e) {
    if (e?.target !== checked.input) checked.input.checked = false;
    if (e?.target !== unchanged.input && e?.target !== checked.input)
      unchanged.input.checked = false;
    tip.textContent = validate();
    tip.hidden = !tip.textContent;
    submit.disabled =
      !!tip.textContent || !checked.input.checked || submit.hasAttribute('data-spent');
  }
  clock(ctx, { form: reviewForm, submit });
  fields.addEventListener('input', changed);
  fields.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT' && !e.isComposing) e.preventDefault();
  });
  changed();
}

// A result is meaningful only after both the selected filter and the default
// path have been replayed. Each has its own observed button and expected text.
function sameButton(a, b) {
  return (
    nonempty(a?.selector) && nonempty(a.label) && a.selector === b?.selector && a.label === b.label
  );
}
function outcomeResult(ctx, name, recorded, reply, change) {
  const { ui } = ctx;
  const { h, el, field, sub } = ui;
  const target = reply.target?.[name],
    reference = reply.reference?.[name];
  ensure(sameButton(recorded, target?.button));
  validTexts(target.texts);
  if (ctx.options.reference) {
    ensure(sameButton(recorded, reference?.button));
    validTexts(reference.texts);
  }
  const selected = field('核对位置', '', { options: { '': '请选择点开后变化的文字' } });
  const confirmed = checkbox(
    name === 'filtered' ? '我已核对筛选后点开的结果' : '我已核对未筛选时点开的结果',
    false,
    ui,
  );
  const edits = new Map();
  const values = el('div');
  target.texts.forEach(({ selector, values }, index) => {
    const preview = values.join(' · ');
    selected.input.add(
      new Option(
        (preview.length > 40 ? preview.slice(0, 39) + '…' : preview) + '　·　' + selector,
        String(index),
      ),
    );
  });
  if (target.texts.length === 1) selected.input.value = '0';
  const current = () => edits.get(selected.read());
  function invalidate() {
    confirmed.input.checked = false;
    change();
  }
  function show() {
    const key = selected.read();
    confirmed.input.checked = false;
    confirmed.input.disabled = !key;
    if (!key) {
      values.replaceChildren();
      return;
    }
    if (!edits.has(key)) {
      const item = target.texts[Number(key)];
      const ref = reference?.texts.find((t) => t.selector === item.selector);
      edits.set(key, resultText(ctx, item, Number(key), ref, true, invalidate, true));
    }
    values.replaceChildren(current().block);
  }
  show();
  selected.input.addEventListener('input', show);
  values.addEventListener('input', () => {
    confirmed.input.checked = false;
  });
  const block = h(
    'section',
    'flow-outcome-row',
    el('strong', (name === 'filtered' ? '筛选后' : '未筛选时') + ' · ' + recorded.label),
    selected.wrap,
    values,
    sub('请核实点开的是预期的记录。'),
    confirmed.wrap,
  );
  block.dataset.flowOutcome = name;
  return {
    block,
    confirmed: () => confirmed.input.checked && current()?.read().every(nonempty),
    different: () => !!current()?.changed(),
    read() {
      ensure(confirmed.input.checked && current());
      return { index: current().index, values: current().read() };
    },
  };
}

function outcomePanel(ctx, change) {
  const { ui, data, options, source } = ctx;
  const { h, el, text, sub, button, field, api, modal } = ui;
  const controls = (path) => data.target[path].buttons ?? [];
  if (!controls('filtered').length && !controls('control').length) return;
  function pick(path, title) {
    const f = field(title, '', { options: { '': '选择页面上的按钮' }, optional: true });
    const list = controls(path),
      other = data.reference?.[path]?.buttons ?? [];
    const matches = (rows, candidate) => rows.filter((b) => sameButton(candidate, b)).length === 1;
    list.forEach((b, index) => {
      if (matches(list, b) && (!options.reference || matches(other, b)))
        f.input.add(new Option(b.label + '　·　' + b.selector, String(index)));
    });
    return f;
  }
  const filtered = pick('filtered', '筛选后点开');
  const control = pick('control', '未筛选时点开');
  const title = el('summary', '继续核对点开后的结果');
  const element = h('details', 'flow-outcome', title);
  if (data.target.filtered.retained === false || data.reference?.filtered.retained === false) {
    element.append(sub('筛选条件发生了变化。请先核对并修复条件保留问题，暂不继续点开。'));
    return { element, issue: () => '', different: () => false, read: () => ({}) };
  }
  if (filtered.input.length < 2 || control.input.length < 2) {
    element.append(
      sub(
        options.reference
          ? '两种操作都需要在当前站点与参考站点找到名称、位置一致的按钮。'
          : '两种操作都需要有可单独辨认的结果按钮。',
      ),
    );
    return { element, issue: () => '', different: () => false, read: () => ({}) };
  }
  const status = sub('');
  status.role = 'status';
  let phase = 'choose',
    trial,
    first,
    second;
  const both = () => filtered.read() && control.read();
  const skip = button(
    '不加这一步',
    () => {
      if (phase !== 'choose') return;
      filtered.input.value = control.input.value = '';
      element.open = false;
      title.focus();
      change();
    },
    'ghost',
  );
  const go = button(
    '试用点开操作',
    async () => {
      if (phase !== 'choose' || !both()) return;
      valid(ctx);
      const request = {
        request: crypto.randomUUID(),
        ticket: source.ticket,
        trial: data.trial,
        filtered: Number(filtered.read()),
        control: Number(control.read()),
      };
      const form = element.closest('form');
      phase = 'running';
      change();
      const unlock = locked(form, element.closest('fieldset'), ui);
      status.textContent = '正在从头运行两种操作，再分别点开选定的结果…';
      try {
        const reply = await api('flow/outcome', request, 85000);
        if (!ui.current() || !form.isConnected || !modal.open) return;
        valid(ctx);
        ensure(
          nonempty(reply?.trial) &&
            reply.trial !== data.trial &&
            !!reply.reference === !!options.reference,
        );
        first = outcomeResult(
          ctx,
          'filtered',
          controls('filtered')[request.filtered],
          reply,
          change,
        );
        second = outcomeResult(ctx, 'control', controls('control')[request.control], reply, change);
        trial = reply.trial;
        phase = 'recorded';
        status.textContent = options.reference
          ? '预期优先使用参考站点同一位置的结果。请分别核对。'
          : '下方是当前观察，请订正错误的文字并分别核对。';
        element.replaceChildren(
          title,
          status,
          h('div', 'flow-outcome-grid', first.block, second.block),
          sub('正式复验每条路径走一次。原请求、响应、页面结果和按钮身份均符合要求后才会点开。'),
        );
      } catch (err) {
        phase = 'failed';
        if (!ui.current() || !form.isConnected || !modal.open) return;
        if (err.staleSession || err.status === 401 || err.status === 403) throw err;
        status.role = 'alert';
        status.className = 'warning';
        status.textContent =
          (err.code ? err.message + ' ' : '点开操作未收到可核对的结果，实际操作可能已发生。') +
          '已保留原输入，不会自动重试。请核实影响后取消并重新核对。';
        element.replaceChildren(title, status);
      } finally {
        unlock();
        if (form.isConnected && modal.open && ui.current()) {
          element.open = true;
          title.focus();
          element.scrollIntoView({ block: 'start' });
          change();
        }
      }
    },
    'main',
  );
  element.append(
    sub('列表显示相同，点开的记录也可能不同。两种操作可以选不同的按钮。'),
    h('div', 'row', filtered.wrap, control.wrap),
    text(
      (options.reference ? '当前站点和参考站点' : '当前站点') +
        '会重新执行两种操作，并在各自结果中点击所选按钮。请只在可信的隔离环境中试用可重复操作的合成数据。',
      'warning',
    ),
    ui.actions(go, skip),
    status,
  );
  return {
    element,
    issue() {
      if (phase === 'running') return '点开操作尚未完成。';
      if (phase === 'failed') return '请取消后重新核对页面与接口。';
      if (phase === 'choose') {
        go.disabled = !both();
        return filtered.read() || control.read()
          ? '请选择两条路径并试用点开操作，或选择「不加这一步」。'
          : '';
      }
      return first.confirmed() && second.confirmed() ? '' : '请分别核对筛选和未筛选时点开的结果。';
    },
    different: () => phase === 'recorded' && first.different(),
    read() {
      if (phase === 'choose' && !filtered.read() && !control.read()) return {};
      ensure(phase === 'recorded');
      return { trial, outcome: { filtered: first.read(), control: second.read() } };
    },
  };
}
