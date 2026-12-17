// Only the server-issued path and result indexes enter the connection
// request. Names, selectors and values are for comparison and display only.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const label = (s) => s.replaceAll('\n', ' ↵ ');
const journey = (steps, expanded) =>
  [
    ...steps.map((s) => '「' + label(s) + '」'),
    ...(expanded ? ['展开「' + label(expanded) + '」'] : []),
  ].join(' → ');
const identity = ({ steps, expanded }) => JSON.stringify([steps, expanded]);
const countSteps = (item) => item.steps.length + Number(!!item.expanded);
const types = new Map([
  ['number', '整数'],
  ['string', '字符串'],
  ['boolean', '布尔值'],
  ['null', '空值'],
]);
const samePlace = (a, b) =>
  a.selector === b.selector && same(a.field, b.field) && a.valueType === b.valueType;
const locationName = (row) =>
  row.field
    ? row.selector + ' · ' + row.field.join('.') + ' · ' + types.get(row.valueType)
    : row.selector;
function validField(type, value) {
  switch (type) {
    case 'number':
      return /^(?:0|-?[1-9][0-9]{0,2})$/.test(value);
    case 'boolean':
      return value === 'true' || value === 'false';
    case 'string':
      return !!value && value === value.trim() && value.length <= 80 && !value.includes('\n');
    case 'null':
      return value === 'null';
    default:
      return false;
  }
}
function formatHint(type) {
  switch (type) {
    case 'number':
      return '保持整数类型，填写 -999 至 999，不加前导零。';
    case 'boolean':
      return '保持布尔类型，填写 true 或 false。';
    case 'string':
      return '保持字符串类型，填写单行短文字，最多 80 字，不加引号。';
    default:
      return '最多 80 字、3 行。';
  }
}
const selected = (step, indexes) =>
  indexes.map((i) => {
    const { selector, values, field, valueType } = step.results[i];
    return { selector, values, ...(field ? { field, valueType } : {}) };
  });
const limit = 5;
const maxResults = 8;
const maxRoutes = 6;

function validate(next, steps, expanded) {
  const strings = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string');
  if (
    !next ||
    typeof next.path !== 'string' ||
    !next.path ||
    !same(next.steps, steps) ||
    next.expanded !== expanded ||
    !strings(next.disclosures ?? []) ||
    (expanded && (next.buttons?.length || next.disclosures?.length)) ||
    !strings(next.buttons) ||
    !Array.isArray(next.results) ||
    !next.results.every(
      (r) =>
        typeof r.selector === 'string' &&
        typeof r.changed === 'boolean' &&
        strings(r.values) &&
        r.values.length &&
        r.values.length <= 12 &&
        (expanded
          ? strings(r.field) &&
            r.field.length >= 1 &&
            r.field.length <= 4 &&
            r.values.length === 1 &&
            r.changed &&
            validField(r.valueType, r.values[0])
          : r.field === undefined && r.valueType === undefined),
    )
  )
    throw Error('试按回执与本次操作不符。');
}

export function siteSteps(observation, ui, current, onChange) {
  if (!observation.buttons?.length && !observation.disclosures?.length) return null;
  const { el, h, sub, text, field, actions, button, api, requireReceipt } = ui;
  const saved = new Map();
  const fixed = () => [...saved.values()].find((route) => route.fix);
  const drafts = new Map();
  let draft = null;
  const overview = h('div', 'site-fix-overview');
  overview.hidden = true;
  function summary() {
    const route = fixed();
    const fix = draft ?? route?.fix;
    overview.hidden = !fix;
    if (fix) {
      const row = draft
        ? step.results[fix.result]
        : route.results[route.indexes.indexOf(fix.result)];
      overview.replaceChildren(
        el(
          'strong',
          '修复操作后的结果　' +
            journey((draft ? step : route).steps, (draft ? step : route).expanded),
        ),
        text(locationName(row) + '　' + describe(row, fix)),
        sub('只纠正这一处。其余已选结果和组内顺序保持不变。'),
      );
    }
    if (element.isConnected) onChange();
  }
  function describe(row, fix) {
    if (fix.value < 0) return '请选择要纠正的值';
    return (
      (row.values.length > 1 ? '第 ' + (fix.value + 1) + ' 项　' : '') +
      '当前「' +
      label(row.values[fix.value]) +
      '」 → ' +
      (fix.expect ? '预期「' + label(fix.expect) + '」' : '请填写正确文字')
    );
  }
  function invalid() {
    if (!draft) return '';
    if (draft.value < 0) return '请选择要纠正的值。';
    const value = draft.expect;
    if (!value.trim()) return '请填写正确文字。';
    if (value === step.results[draft.result].values[draft.value])
      return '正确文字与原值相同，请核对。';
    const type = step.results[draft.result].valueType;
    if (type && !validField(type, value)) return formatHint(type);
    if (value.trim() !== value || value.length > 80 || value.split('\n').length > 3)
      return '请输入 1 至 80 字，最多 3 行，首尾不留空白。';
    if (!/^[\p{L}\p{M}\p{N} \n,，、。·!！?？&'’()（）“”‘’-]+$/u.test(value))
      return '请使用文字、数字、空格和常用标点。';
    return '';
  }
  const initial = {
    steps: [],
    buttons: observation.buttons ?? [],
    disclosures: observation.disclosures ?? [],
    results: [],
  };
  let step = initial,
    busy = false,
    stopped = false;
  let boxes = [];
  const title = el('summary');
  const history = h('div', 'site-paths');
  const results = h('div', 'site-findings');
  const next = h('div', 'site-next');
  const message = sub('');
  message.role = 'status';
  message.tabIndex = -1;
  const quick = h('div', 'site-quick');
  const area = h('fieldset', 'site-actions', history, quick, results, next);
  const element = h(
    'details',
    'site-steps',
    title,
    text(
      '仅限可信且无敏感信息的本机页面。每次试按或展开详情都会在新浏览器从头重放，包括前面选过的操作。脚本可能产生实际影响，取消也无法撤销。请只试能安全重复的操作。',
      'warning',
    ),
    sub(
      '每条最多 5 步，展开详情只能是最后一步。可加入 6 条。授权交付后会逐条自动复验，后续使用本方案的任务也会重复这些操作。',
    ),
    area,
    message,
  );
  const live = () => current() && element.isConnected && element.closest('dialog')?.open;
  const key = () => identity(step);
  function indexes() {
    return boxes.flatMap((box, i) => (box.checked ? [i] : []));
  }
  // The service invalidates the original path even if only an unselected result changes.
  const snapshot = () => JSON.stringify([step.results, step.buttons, step.disclosures ?? []]);
  const expired = () => saved.has(key()) && saved.get(key()).snapshot !== snapshot();
  function mismatch() {
    const route = saved.get(key());
    if (!route) return indexes().length > 0;
    return (
      expired() ||
      !same(draft, route.fix ?? null) ||
      !same(route.results, selected(step, indexes()))
    );
  }
  function inform(value, warning = false) {
    element.open = true;
    message.className = warning ? 'warning' : 'sub';
    message.textContent = value;
    message.focus();
  }
  function clean() {
    if (busy) {
      inform('正在试按，请等结果返回。', true);
      return false;
    }
    if (expired()) {
      inform('再次试按后，页面的按钮或文字有变化。请核对后更新，或移除旧路径。', true);
      return false;
    }
    if (mismatch()) {
      inform('还有未保存的结果。请选择「加入验证」或「更新验证」，也可以放弃本次选择。', true);
      return false;
    }
    return true;
  }
  function showValues(row, fix) {
    return h(
      'span',
      'site-values',
      el('code', row.selector),
      row.field ? el('strong', row.field.join('.') + ' · ' + types.get(row.valueType)) : null,
      ...row.values.map((v, i) => el('span', fix?.value === i ? describe(row, fix) : label(v))),
    );
  }
  // A cancelled correction must never turn the observed wrong value into a guard.
  function cancelSaved(route) {
    const pos = route.indexes.indexOf(route.fix.result);
    route.indexes.splice(pos, 1);
    route.results.splice(pos, 1);
    delete route.fix;
    if (!route.indexes.length) saved.delete(identity(route));
  }
  function showHistory() {
    title.textContent =
      (initial.disclosures.length || step.disclosures?.length || step.expanded
        ? '试用按钮或展开详情，核对操作结果'
        : '试用页面按钮，保护操作结果') + (saved.size ? ' · 已加 ' + saved.size + ' 条' : '');
    history.replaceChildren();
    let number = 0;
    for (const [id, route] of saved) {
      number++;
      history.append(
        h(
          'div',
          'site-path',
          el(
            'details',
            el(
              'summary',
              '路径 ' +
                number +
                '　' +
                journey(route.steps, route.expanded) +
                ' · ' +
                route.results.length +
                ' 项',
            ),
            ...route.results.map((r, i) =>
              showValues(r, route.indexes[i] === route.fix?.result ? route.fix : null),
            ),
            route.fix && key() !== id
              ? button(
                  '取消纠正',
                  () => {
                    cancelSaved(route);
                    showHistory();
                    summary();
                    inform('已取消纠正，保留其余验证项。');
                  },
                  'ghost',
                )
              : null,
          ),
          button(
            '移除路径 ' + number,
            () => {
              saved.delete(id);
              if (key() === id) render();
              else {
                showHistory();
                summary();
              }
              inform('已移除这条路径。');
            },
            'ghost',
          ),
        ),
      );
    }
  }
  function record() {
    const chosen = indexes();
    if (expired() && saved.get(key()).fix && !draft)
      return inform('原修复路径已变化。请重新选择要纠正的结果，或移除旧路径。', true);
    if (invalid()) return inform(invalid(), true);
    if (draft && !chosen.includes(draft.result)) return inform('请选择要纠正的结果。', true);
    if (!chosen.length || chosen.length > maxResults)
      return inform('请勾选 1 至 8 项要保留的结果。', true);
    const previous = saved.has(key());
    if (!previous && saved.size >= maxRoutes)
      return inform('已有 6 条验证路径。请移除不再需要的路径后再加入。', true);
    saved.set(key(), {
      path: step.path,
      steps: step.steps,
      expanded: step.expanded,
      indexes: chosen,
      results: selected(step, chosen),
      snapshot: snapshot(),
      fix: draft && { ...draft },
    });
    render();
    inform(
      (previous ? '已更新' : '已加入') +
        ' · ' +
        journey(step.steps, step.expanded) +
        '。可继续试按、重新开始或确认接入。',
    );
  }
  function showResults() {
    boxes = [];
    results.replaceChildren();
    const previous = saved.get(key());
    draft = previous?.fix && !expired() ? { ...previous.fix } : null;
    summary();
    if (!step.path) return;
    const heading = el(
      'strong',
      (step.expanded ? '已展开详情 · ' : '已试按 ') +
        countSteps(step) +
        ' 步　' +
        journey(step.steps, step.expanded),
    );
    heading.tabIndex = -1;
    results.append(heading);
    if (expired())
      results.append(
        text('旧路径已失效。按钮或文字与上次不同，请重新核对并更新，或移除旧路径。', 'warning'),
      );
    if (!step.results.length) {
      results.append(
        sub(
          previous
            ? '同一路径未找到原有结果。请移除旧路径后重新试按。'
            : '这一步没有可单独核对的文字。可继续试按或重新开始。',
        ),
      );
      return;
    }
    if (step.results.some((r) => r.values.some((v) => v.includes('\n'))))
      results.append(sub('↵ 表示页面文字的换行。'));
    const changed = el('div');
    const other = el('details', el('summary', '其他可验证的文字'));
    const count = sub('');
    count.role = 'status';
    const save = button(previous ? '更新验证' : '加入验证', record);
    const discard = button(
      '放弃本次选择',
      () => {
        showResults();
        inform(previous ? '已恢复这条路径原先的选择。' : '已放弃本次选择。');
      },
      'ghost',
    );
    function refresh() {
      const n = indexes().length;
      summary();
      count.textContent =
        '已选 ' + n + ' / ' + maxResults + (mismatch() ? ' 项，尚未加入本次验证。' : ' 项。');
      boxes.forEach((b, i) => {
        b.disabled = i === draft?.result || (!b.checked && n >= maxResults);
      });
      discard.disabled = expired() || !mismatch();
    }
    const controls = [];
    function showEdit(i) {
      const { row, area, action } = controls[i];
      const active = draft?.result === i;
      area.replaceChildren();
      action.hidden = active;
      if (!active) return;
      const list =
        row.values.length > 1
          ? field('要纠正的值', '', { optional: true, options: { '': '请选择组内的值' } })
          : null;
      const answer = field('正确文字', draft.expect, {
        optional: true,
        rows: 2,
        max: 80,
        placeholder: '修改后应该看到什么？',
      });
      const status = sub('');
      status.role = 'status';
      const cache = () => JSON.stringify([step.path, i, draft.value]);
      if (draft.expect) drafts.set(cache(), draft.expect);
      function preview() {
        message.textContent = '';
        answer.input.disabled = draft.value < 0;
        status.className = invalid() ? 'sub' : 'site-corrected';
        status.textContent = invalid() || describe(row, draft);
        refresh();
      }
      if (list) {
        list.input.setAttribute('aria-label', '要纠正的值');
        row.values.forEach((value, j) =>
          list.input.add(new Option('第 ' + (j + 1) + ' 项 · ' + label(value), String(j))),
        );
        list.input.value = draft.value < 0 ? '' : String(draft.value);
        list.input.onchange = () => {
          draft.value = list.read() === '' ? -1 : Number(list.read());
          answer.input.value = draft.expect = drafts.get(cache()) ?? '';
          preview();
        };
      }
      if (draft.value >= 0 && !draft.expect)
        draft.expect = answer.input.value = drafts.get(cache()) ?? '';
      answer.input.oninput = () => {
        draft.expect = answer.input.value;
        drafts.set(cache(), draft.expect);
        preview();
      };
      const cancel = button(
        '取消纠正',
        () => {
          boxes[i].checked = false;
          if (previous?.fix) cancelSaved(previous);
          save.textContent = saved.has(key()) ? '更新验证' : '加入验证';
          draft = null;
          showEdit(i);
          showHistory();
          refresh();
          inform('已取消纠正，原错误值不再作为检查要求。');
        },
        'ghost',
      );
      area.append(
        el('strong', '主要目标'),
        ...(list ? [list.wrap] : []),
        answer.wrap,
        status,
        sub(formatHint(row.valueType) + '其余已选值和顺序不变。'),
        cancel,
      );
      preview();
    }
    function edit(i) {
      message.textContent = '';
      if (fixed() && fixed() !== previous)
        return inform('一次只纠正一处。请展开已加入的修复路径，点击「取消纠正」后再选择。', true);
      const before = draft?.result;
      if (before === undefined && !boxes[i].checked && indexes().length >= maxResults)
        return inform('本条路径已选 8 项，请先取消一项。', true);
      if (before !== undefined) boxes[before].checked = false;
      boxes[i].checked = true;
      draft = { result: i, value: step.results[i].values.length === 1 ? 0 : -1, expect: '' };
      if (before !== undefined) showEdit(before);
      showEdit(i);
      controls[i].area.querySelector('select,textarea').focus();
    }
    for (const [i, row] of step.results.entries()) {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = !!previous?.results.some(
        (r) => samePlace(r, row) && same(r.values, row.values),
      );
      box.addEventListener('change', refresh);
      boxes.push(box);
      if (
        expired() &&
        previous?.fix &&
        samePlace(previous.results[previous.indexes.indexOf(previous.fix.result)], row)
      )
        box.checked = false;
      const action =
        row.valueType === 'null'
          ? sub('空值只能保留。')
          : button('纠正这个结果', () => edit(i), 'ghost');
      const area = h('div', 'site-fix');
      controls.push({ row, area, action });
      const item = el('div', el('label', box, showValues(row)), action, area);
      item.dataset.siteResult = '';
      if (row.field) item.dataset.field = row.field.join('.');
      (row.changed ? changed : other).append(item);
      if (!row.changed && box.checked) other.open = true;
    }
    if (draft) showEdit(draft.result);
    if (changed.childElementCount)
      results.append(
        sub(
          step.expanded
            ? '只列出详情中可核对的字段。勾选要保留的值和类型，或纠正其中一处。未选字段仅供复现参考。'
            : '以下文字与上一步不同。勾选要保留的结果，或纠正其中一处。未勾选的文字仅供复现参考。',
        ),
        changed,
      );
    else {
      results.append(sub('未观察到可核对的文字变化。仍可选择要保留的结果。'));
      other.open = true;
    }
    if (other.children.length > 1) results.append(other);
    results.append(count, actions(save, discard));
    refresh();
  }

  function plan(kind, index) {
    return kind === 'button'
      ? { steps: [...step.steps, step.buttons[index]] }
      : { steps: step.steps, expanded: step.disclosures[index] };
  }
  async function trial(source, kind, index) {
    if (source !== step || !live() || stopped || !clean()) return;
    requireReceipt();
    const { steps, expanded } = plan(kind, index);
    const submit = element.closest('form').querySelector('button[type=submit]');
    submit.disabled = area.disabled = busy = true;
    area.setAttribute('aria-busy', 'true');
    inform('正在从头执行 ' + journey(steps, expanded) + '，请稍候…');
    try {
      const reply = await api(
        'site/step',
        {
          ticket: observation.ticket,
          request: crypto.randomUUID(),
          ...(step.path ? { path: step.path } : {}),
          [kind]: index,
        },
        45000,
      );
      if (!live()) return;
      validate(reply, steps, expanded);
      step = reply;
      element.open = true;
      render();
      message.textContent = '';
      results.firstElementChild.focus();
    } catch (err) {
      if (!live()) return;
      if (err.staleSession || err.status === 401 || err.status === 403) throw err;
      if (!err.code || !err.status || err.status >= 500 || err.code === 'SITE_ATTEMPT') {
        stopped = true;
        inform(
          '本次试按的结果尚未确认，操作可能已经发生。请先检查页面，再取消并重新核对站点。不会自动重试。',
          true,
        );
      } else {
        stopped = ['SITE_STALE', 'SITE_CHANGED', 'SITE_CONNECTED'].includes(err.code);
        inform(err.message + ' 试按可能已产生影响。请先核对实际页面。', true);
      }
    } finally {
      busy = false;
      area.removeAttribute('aria-busy');
      area.disabled = stopped;
      submit.disabled =
        stopped || submit.hasAttribute('data-waiting-for') || submit.hasAttribute('data-spent');
    }
  }

  // A quoted name can shorten selection. Only a click on its trial button
  // authorizes a request, never the goal text or a change in a select.
  const requestText = ui.goal();
  const quoted = new Set(
    [
      ...ui.goal().matchAll(/「([^」]+)」|“([^”]+)”|『([^』]+)』|‘([^’]+)’|"([^"]+)"|'([^']+)'/gu),
    ].map((match) => match[0].slice(1, -1)),
  );
  function mentions(kind, names) {
    const action = kind === 'button' ? '点击' : '展开';
    return names.filter((name) => {
      if (quoted.has(name)) return true;
      const pos = requestText.indexOf(action + name);
      return (
        pos >= 0 &&
        /^(?:$|[，。！？、；\s,.;!?]|时|后|再)/u.test(
          requestText.slice(pos + action.length + name.length),
        )
      );
    });
  }
  // Showing the choices is passive. Never submit a trial from the goal.
  if (
    mentions('button', initial.buttons).length === 1 ||
    mentions('disclosure', initial.disclosures).length === 1
  )
    element.open = true;
  function shortcuts(source, kind, names) {
    const matches = mentions(kind, names);
    const choices = matches.length === 1 ? matches : names.length <= 2 ? names : [];
    return choices
      .filter((name) => kind === 'disclosure' || !source.steps.includes(name))
      .map((name) =>
        button((kind === 'button' ? '试按' : '展开') + '「' + label(name) + '」', () =>
          trial(source, kind, names.indexOf(name)),
        ),
      );
  }
  function choose(container, source, kind, names) {
    const open = kind === 'disclosure';
    const picker = field(open ? '要展开的详情' : '要试按的按钮', '', {
      optional: true,
      options: { '': open ? '请选择一个详情' : '请选择一个按钮' },
    });
    names.forEach((name, i) => picker.input.add(new Option(label(name), String(i))));
    const sequence = sub('');
    sequence.role = 'status';
    picker.input.onchange = () => {
      const planned = picker.read() && plan(kind, Number(picker.read()));
      sequence.textContent = planned
        ? '将从头执行 ' + journey(planned.steps, planned.expanded)
        : '';
    };
    const go = button(open ? '展开此详情' : '试按此按钮', () => {
      if (!picker.read()) {
        inform(open ? '请选择这次要展开的详情。' : '请选择这次要试按的按钮。', true);
        picker.input.focus();
        return;
      }
      return trial(source, kind, Number(picker.read()));
    });
    container.append(h('div', 'site-picker', picker.wrap, go), sequence);
  }
  function render() {
    showHistory();
    showResults();
    next.replaceChildren();
    quick.replaceChildren();
    const details = step.disclosures ?? [];
    if (!step.expanded && countSteps(step) < limit && (step.buttons.length || details.length)) {
      const buttons = shortcuts(step, 'button', step.buttons);
      const disclosures = shortcuts(step, 'disclosure', details);
      const prompt = [...buttons.slice(0, disclosures.length ? 1 : 2), ...disclosures].slice(0, 2);
      if (prompt.length) {
        quick.append(
          sub(
            step.steps.length
              ? '先重放 ' + journey(step.steps) + '，再执行所选操作。'
              : '点击下方按钮，会立即在新浏览器中试用。',
          ),
          actions(...prompt),
        );
      }
      if (details.length) choose(quick, step, 'disclosure', details);
      if (step.buttons.length) choose(next, step, 'button', step.buttons);
    } else
      next.append(
        sub(
          step.expanded
            ? '详情已是最后一步。可选择字段加入验证，或重新开始。'
            : countSteps(step) >= limit
              ? '本路径已达 5 步上限。'
              : '没有可继续试按的按钮或详情。',
        ),
      );
    if (step.path) {
      const reset = button(
        '重新开始',
        () => {
          if (!clean()) return;
          step = initial;
          render();
          inform('已回到起点，已加入的路径仍保留。');
        },
        'ghost',
      );
      next.append(reset);
    }
  }
  render();
  return {
    element,
    overview,
    correcting: () => !!(draft || fixed()),
    protectedByPath: () => !!fixed() && saved.size > 1,
    request() {
      if (stopped || !clean()) return null;
      if (!saved.size) return {};
      const target = fixed();
      return {
        routes: [...saved.values()].map((r) => ({ path: r.path, results: r.indexes })),
        ...(target ? { correction: { path: target.path, ...target.fix } } : {}),
      };
    },
    matches(profile, hasGuard) {
      const routes = profile.sitePaths ?? [];
      const checks = profile.checks.filter((c) => c.id.startsWith('web-path-'));
      const target = fixed();
      const fix = target?.fix;
      const idx = [...saved.values()].indexOf(target);
      const pos = fix ? target.indexes.indexOf(fix.result) : -1;
      const receipt = profile.correction;
      if (
        fix &&
        (receipt?.route !== idx ||
          receipt.result !== pos ||
          receipt.value !== fix.value ||
          receipt.observed !== target.results[pos].values[fix.value] ||
          profile.checks.length !== saved.size + Number(hasGuard))
      )
        return false;
      return (
        checks.length === saved.size &&
        checks.every(
          (c, i) =>
            c.id === 'web-path-' + (i + 1) &&
            c.category === (idx === i ? 'required' : 'protect') &&
            c.method === 'automated',
        ) &&
        routes.length === saved.size &&
        [...saved.values()].every((route, i) => {
          const got = routes[i];
          return (
            same(route.steps, got.steps) &&
            route.expanded === got.expanded &&
            got.results.length === route.results.length &&
            route.results.every(
              (row, j) =>
                samePlace(row, got.results[j]) &&
                same(
                  i === idx && j === pos ? row.values.with(fix.value, fix.expect) : row.values,
                  got.results[j].values,
                ),
            )
          );
        })
      );
    },
  };
}
