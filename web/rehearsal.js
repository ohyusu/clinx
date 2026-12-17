function node(tag, cls, ...content) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  el.append(...content);
  return el;
}

function button(id, label, run, cls = '') {
  const el = node('button', cls, label);
  el.type = 'button';
  if (id) el.id = 'trial-' + id;
  el.onclick = run;
  return el;
}

function checkList(summary, checks) {
  return node(
    'details',
    'trial-checks',
    node('summary', '', summary + '（' + checks.length + ' 项）'),
    ...checks.map((c) =>
      node(
        'div',
        '',
        node('span', 'caption', c.category === 'protect' ? '保持不变' : '必要变化'),
        node('p', '', c.when),
        node('p', 'trial-expect', '预期　', c.expect),
      ),
    ),
  );
}

const fields = {
  when: '触发条件或操作',
  expect: '预期结果',
  protectWhen: '反例或例外情况',
  protectExpect: '反例下的预期结果',
};

export function rehearsalPanel(trial, { selected, onAdopt, onRemove }) {
  const { topic, paths } = trial;
  let path = paths.find((item) => item.id === selected?.path) ?? paths[0];
  let step = 0;
  const title = node('h2', '', '先试一次');
  title.id = 'trial-title';
  const pending = node('span', 'tag', '待定');
  pending.id = 'trial-state';
  const body = node('div', 'trial-body');
  body.id = 'trial-body';
  const decision = node('div', 'trial-decision');
  const error = node('p', 'error');
  error.id = 'trial-error';
  error.setAttribute('aria-live', 'assertive');
  error.tabIndex = -1;
  const toggle = button('toggle', '', () => {
    body.hidden = !body.hidden;
    clearError();
    reflectToggle();
  });
  toggle.setAttribute('aria-controls', body.id);

  function reflectToggle() {
    pending.hidden = !!selected;
    toggle.setAttribute('aria-expanded', String(!body.hidden));
    toggle.textContent = body.hidden ? '展开试算' : selected ? '收起试算' : '暂缓选择';
  }

  const pathsBar = node('div', 'trial-paths');
  pathsBar.role = 'group';
  pathsBar.setAttribute('aria-label', '试算场景');
  for (const scenario of paths) {
    const pick = button('', scenario.label, () => {
      if (path === scenario) return;
      path = scenario;
      showStep(0);
    });
    pick.dataset.trialPath = scenario.id;
    pathsBar.append(pick);
  }
  const setup = node('p');
  const history = node('ol', 'trial-history');
  history.setAttribute('aria-label', '操作顺序');
  const progress = node('span', 'trial-progress');
  const next = button('next', '', () => showStep(step + 1), 'main');
  const back = button('back', '上一步', () => showStep(step - 1));
  const last = button('last', '直达最后一步', () => showStep(path.options[0].steps.length));
  const reset = button('reset', '重置', () => showStep(0));
  const controls = node('div', 'trial-controls', next, back, last, reset, progress);
  const results = node('div', 'trial-results');
  results.setAttribute('aria-live', 'polite');
  results.setAttribute('aria-atomic', 'true');
  const preview = node('details', 'trial-preview', node('summary', '', '采用后会加入哪些检查？'));
  for (const opt of path.options) preview.append(checkList(opt.label, opt.checks));

  function showStep(index) {
    const steps = path.options[0].steps;
    step = index;
    for (const pick of pathsBar.children)
      pick.setAttribute('aria-pressed', String(pick.dataset.trialPath === path.id));
    setup.textContent = path.setup;
    progress.textContent = (step ? '第 ' + step + ' / ' : '共 ') + steps.length + ' 步';
    history.replaceChildren(
      ...steps.map(({ action }, i) => {
        const item = node('li', i < step ? 'played' : '', action);
        if (i + 1 === step) item.setAttribute('aria-current', 'step');
        return item;
      }),
    );
    next.textContent = step === steps.length ? '已到最后一步' : '下一步 · ' + steps[step].action;
    const active = document.activeElement;
    back.disabled = reset.disabled = step === 0;
    next.disabled = last.disabled = step === steps.length;
    if (controls.contains(active) && active.disabled) (step ? back : next).focus();
    renderOptions();
    if (step && results.querySelector('.trial-impact').getBoundingClientRect().bottom > innerHeight)
      controls.scrollIntoView({ block: 'start' });
  }

  function renderOptions() {
    const columns = node('div', 'trial-options');
    for (const opt of path.options) {
      const chosen = selected?.option === opt.id;
      const column = node('article', 'trial-option', node('h4', '', opt.label));
      if (step) {
        const current = opt.steps[step - 1];
        column.append(
          node(
            'p',
            'trial-result',
            ...current.result.split(/(?<=。)/u).map((part) => node('span', '', part)),
          ),
          node('p', 'trial-impact', current.consequence),
        );
      }
      const adopt = button('', chosen ? '当前规则' : '采用 · ' + opt.label, () =>
        change({ topic, path: path.id, option: opt.id }),
      );
      adopt.dataset.trialOption = opt.id;
      adopt.disabled = chosen;
      column.append(node('p', 'trial-cost', node('strong', '', '取舍　'), opt.tradeoff), adopt);
      columns.append(column);
    }
    results.replaceChildren(
      node(
        'p',
        'trial-now',
        step ? '试算结果 · ' + path.options[0].steps[step - 1].action : '比较规则',
      ),
      columns,
    );
  }

  // Keep the editor mounted while exploring paths, collapsing or removing a choice.
  const editor = node('div', 'trial-editor');
  editor.id = 'trial-editor';
  const inputs = {};
  const row = node('div', 'row');
  for (const [key, label] of Object.entries(fields)) {
    const input = node('textarea');
    input.id = 'trial-' + key;
    input.rows = 2;
    input.maxLength = 600;
    input.value = selected?.custom?.[key] ?? '';
    input.oninput = clearError;
    inputs[key] = input;
    row.append(node('label', '', node('span', '', label), input));
  }
  const write = button('write', '', () => {
    showEditor(editor.hidden);
    if (!editor.hidden) inputs.when.focus();
  });
  write.setAttribute('aria-controls', editor.id);
  function showEditor(open) {
    clearError();
    editor.hidden = !open;
    write.textContent = open ? '收起自己的规则' : '写自己的规则';
    write.setAttribute('aria-expanded', String(open));
  }
  function clearError() {
    error.textContent = '';
    for (const input of Object.values(inputs)) {
      input.removeAttribute('aria-invalid');
      input.removeAttribute('aria-describedby');
    }
  }
  const confirm = button(
    'confirm',
    '采用我的规则',
    () => {
      clearError();
      const custom = {};
      for (const [key, input] of Object.entries(inputs)) {
        custom[key] = input.value.trim();
        if (!custom[key] || custom[key].length > 600 || /[\r\n]/u.test(custom[key])) {
          error.textContent = '请用一行文字填写「' + fields[key] + '」，最多 600 字。';
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-describedby', error.id);
          input.focus();
          return;
        }
      }
      change({ topic, option: 'custom', path: path.id, custom });
    },
    'main',
  );
  editor.append(
    node('p', 'sub', '写一条希望发生的变化，再写一条需要保护的反例。每项限一行，最多 600 字。'),
    row,
    confirm,
  );

  function change(choice) {
    clearError();
    try {
      if (choice) onAdopt(choice);
      else onRemove();
    } catch (err) {
      error.textContent =
        err?.message || (typeof err === 'string' ? err : '未能更新规则，请重试。');
      error.focus();
      return;
    }
    selected = choice;
    showEditor(false);
    renderDecision();
    renderOptions();
    if (choice) decision.focus();
    else toggle.focus();
  }

  function renderDecision() {
    reflectToggle();
    decision.replaceChildren();
    pending.textContent = '待定';
    if (!selected) return;
    const opt = path.options.find((o) => o.id === selected.option);
    const custom = selected.custom;
    const checks = custom
      ? [
          { category: 'required', when: custom.when, expect: custom.expect },
          { category: 'protect', when: custom.protectWhen, expect: custom.protectExpect },
        ]
      : opt.checks;
    decision.tabIndex = -1;
    decision.append(
      node(
        'div',
        'line',
        node('strong', '', '已采用 · ', custom ? '自定规则' : opt.label),
        button('remove', '移除选择', () => change()),
      ),
      checkList('保存时将加入目标的检查', checks),
    );
  }

  body.append(
    node('p', 'sub', trial.premise),
    node('div', 'trial-scene', pathsBar, setup, history, controls),
    results,
    node('div', 'line trial-footer', preview, write),
    editor,
  );
  const panel = node(
    'section',
    'card rehearsal',
    node(
      'div',
      'line',
      node(
        'div',
        'trial-title',
        node('div', 'line', title, pending),
        node('span', 'sub', '纸面试算，不会产生真实业务结果。'),
      ),
      toggle,
    ),
    node('h3', 'trial-question', trial.question),
    decision,
    body,
    error,
  );
  panel.id = 'rehearsal';
  panel.setAttribute('aria-labelledby', title.id);
  showEditor(false);
  showStep(0);
  renderDecision();
  return panel;
}
