// The shared fields describe one visit. Each finding still has its own outcome,
// observed text and reference, bound to one cell on the displayed version.
export function experienceSession(result, ui) {
  const {
    el,
    h,
    text,
    sub,
    field,
    popup,
    operators,
    needsExperience,
    keyOf,
    target,
    submit,
    sha256,
    categories,
  } = ui;
  const { work: w } = result;
  const waiting = result.cells.filter(needsExperience);
  const groups = w.goal.combinations
    .map((group) => ({
      group,
      cells: waiting.filter((c) => c.combination === group.id),
    }))
    .filter((g) => g.cells.length >= 2);
  if (
    !result.complete ||
    w.archived ||
    w.pending ||
    w.goal.pendingRule ||
    !w.candidate ||
    !groups.length
  )
    throw Error('请先核对当前版本和待体验项。只有同组至少两项时才能一起记录。');
  const picker =
    groups.length === 1
      ? null
      : field('验证条件', '', {
          options: Object.fromEntries([
            ['', '请选择本次体验的一组条件'],
            ...groups.map(({ group, cells }) => [
              group.id,
              group.id +
                ' · ' +
                group.environment +
                ' · ' +
                group.consumer +
                '（' +
                cells.length +
                ' 项）',
            ]),
          ]),
        });
  const operator = field('操作来源', '', {
    optional: true,
    options: { '': '未说明', ...operators },
  });
  const location = field('在哪里体验的？', '', { max: 240, placeholder: '页面、设备或文档版本' });
  const scope = el('div');
  const body = el('div');
  const status = sub('');
  status.role = 'status';
  const hint = sub('每项分别选择结果并填写观察。两栏都留空时跳过。');
  const lock = sub('');
  const content = h(
    'section',
    'experience-session',
    el('strong', w.goal.title),
    el(
      'details',
      el(
        'summary',
        '目标 r' + w.rev + ' · 观察轮次 ' + w.window + ' · 成果 ' + w.candidate.slice(0, 12),
      ),
      sub('工作 ' + w.project + ' / ' + w.work),
      el('code', w.candidate),
    ),
    picker?.wrap,
    lock,
    scope,
    h('div', 'row', operator.wrap, location.wrap),
    hint,
    body,
    status,
    sub(
      '操作来源由你声明。保存时刻作为本组观察时间。保存不会自动验收，也不能核实加载的组件、解除错版或单独确认带操作现场的反馈已修复。',
    ),
  );
  let selected,
    rows = [],
    version = 0;
  const touched = ({ actual, outcome }) => Boolean(actual.input.value || outcome.read());
  const hasInput = () => !!(location.input.value || operator.read() || rows.some(touched));
  function update() {
    const active = rows.filter(touched);
    const ready = active.filter(({ actual, outcome }) => actual.read() && outcome.read());
    if (picker) {
      picker.input.disabled = hasInput();
      lock.textContent = picker.input.disabled ? '已锁定本组。清空输入后可切换条件。' : '';
    }
    const message = selected
      ? '已填完整 ' +
        ready.length +
        ' 项 · 待补充 ' +
        (active.length - ready.length) +
        ' 项 · 暂不记录 ' +
        (rows.length - active.length) +
        ' 项'
      : '';
    if (message !== status.textContent) status.textContent = message;
  }
  function select() {
    if (picker && selected && hasInput()) {
      picker.input.value = selected.group.id;
      update();
      return;
    }
    selected = picker ? groups.find(({ group }) => group.id === picker.read()) : groups[0];
    operator.input.disabled = location.input.disabled = !selected;
    scope.replaceChildren();
    body.replaceChildren();
    rows = [];
    if (selected) {
      const { group, cells } = selected;
      scope.append(
        text('环境 ' + group.environment + ' · 使用方 ' + group.consumer + ' · 数据 ' + group.data),
        sub('验证条件 ' + group.id + ' · 待体验 ' + cells.length + ' 项'),
      );
      rows = cells.map((c, i) => {
        const actual = field('实际看到了什么？', '', { rows: 2, max: 4000, optional: true });
        const outcome = field('本项结果', '', {
          optional: true,
          options: {
            '': '暂不记录',
            pass: '符合预期',
            fail: '不符合预期',
            unknown: '无法确认',
          },
        });
        const box = el(
          'fieldset',
          el('legend', i + 1 + '　' + categories[c.criterion.category] + ' · ' + c.check),
          text(c.criterion.when),
          el('strong', '预期　' + c.criterion.expect),
          outcome.wrap,
          actual.wrap,
        );
        box.dataset.experienceCheck = c.check;
        body.append(box);
        return { c, actual, outcome };
      });
    }
    update();
  }
  if (picker) picker.input.onchange = select;
  function edited() {
    version++;
    update();
  }
  content.addEventListener('input', edited);
  content.addEventListener('change', edited);
  select();
  function invalid(item, message) {
    item.input.focus();
    item.input.setCustomValidity(message);
    item.input.reportValidity();
    item.input.setCustomValidity('');
    throw Error(message);
  }
  return popup(
    '一起记录体验',
    [content],
    '保存本组体验',
    async (form) => {
      if (!selected || (picker && picker.read() !== selected.group.id))
        throw Error('请重新核对本次体验的验证条件。');
      const route = location.read();
      if (!route) invalid(location, '请填写实际体验位置。');
      const active = rows.filter(touched);
      if (!active.length) invalid(rows[0].outcome, '请至少记录一项结果与实际观察。');
      const snapshot = version;
      const observedAt = Date.now();
      const data = active.map(({ c, actual, outcome }) => {
        if (!outcome.read())
          invalid(outcome, '已填写实际观察，请选择本项结果，或清空观察后暂不记录。');
        if (!actual.read()) invalid(actual, '请填写这项的实际观察，无法确认时请说明原因。');
        return {
          ...keyOf(c),
          outcome: outcome.read(),
          actual: actual.read(),
          route,
          ...(operator.read() ? { operator: operator.read() } : {}),
          observedAt,
          loaded: [],
        };
      });
      const items = await Promise.all(
        data.map(async (item) => ({
          ...item,
          reference: await sha256(new TextEncoder().encode(JSON.stringify(item))),
        })),
      );
      if (!form.isConnected || !form.closest('dialog')?.open) return false;
      if (version !== snapshot) throw Error('内容已修改，尚未提交。请核对后重新保存。');
      return submit({ type: 'record', ...target(w), items }, 'manual');
    },
    { focusHeading: true },
  );
}
