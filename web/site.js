import { labelOutcome } from './label.js';
import { siteSteps } from './site-steps.js';

// A hint can preselect a single, unambiguous landmark. An indexed selector
// or a matching string elsewhere does not identify the requested control.
function suggest(controls, place, literal) {
  if (!place) return '';
  const name = place.replace(/的?(文案|文字|文本)$|\s+(label|text|copy)$/iu, '');
  const tag = [
    [/(?<!副)标题$|\b(title|heading)$/iu, 'h1'],
    [/页脚$|\bfooter$/iu, 'footer'],
    [/页眉$|\bheader$/iu, 'header'],
    [/^(?:按钮|button)$/iu, 'button'],
    [/^(?:链接|link)$/iu, 'a'],
  ].find(([pattern]) => pattern.test(name))?.[1];
  if (!tag) return '';
  const matches = controls.filter((item) => item.tag === tag);
  if (matches.length !== 1 || matches[0].selector !== tag) return '';
  if (literal && matches[0].text !== literal) return '';
  return String(controls.indexOf(matches[0]));
}

export function sitePanel(options, ui) {
  const { el, h, text, sub, button, actions, api, note, goal, current, requireReceipt } = ui;
  const status = sub('');
  status.role = 'status';
  const action = button('核对站点来源', async () => {
    requireReceipt();
    const input = goal();
    status.textContent = '正在用浏览器打开站点，逐个比对本机文件…';
    let observation;
    try {
      observation = await api('site/observe', {}, 45000);
    } catch (error) {
      if (current()) throw error;
      return;
    } finally {
      status.textContent = '';
    }
    if (!current() || document.querySelector('dialog[open]')) return;
    if (input !== goal()) {
      note('需求已变化。已保留新内容，请重新核对站点。');
      return;
    }
    requireReceipt();
    review(options, observation, input, ui);
  });
  return h(
    'section',
    'site-panel',
    h('div', 'line', el('strong', '接入本机站点'), el('code', options.site)),
    text(
      '点击后会启动浏览器，通过 GET 读取页面和资源，会运行页面脚本。请仅核对可信、无敏感数据的本机页面，包括折叠的详情。',
    ),
    sub('浏览器　' + options.browser),
    sub('只核对文件来源，不启动编辑程序、不保存工作或配置。'),
    actions(action, status),
  );
}

function review(options, observation, input, ui) {
  const { el, h, text, sub, field, popup, api, current, requireReceipt, connected } = ui;
  const { root, page, files, controls, config, writable, ticket } = observation;
  if (
    !controls.length ||
    (controls.length < 2 && !observation.buttons?.length && !observation.disclosures?.length) ||
    !writable.length
  )
    throw Error(
      '请核对站点。需要可保留的初始文字、可改的文件，以及另一个文字位置、可试按的按钮或可展开的详情。',
    );
  const hint = labelOutcome(input);
  // Native select labels collapse whitespace. Only the presentation changes.
  const visible = (value) => value.replaceAll('\n', ' ↵ ');
  function pick(label, place, literal) {
    const fieldset = field(label, '', { options: { '': '请选择页面上的文字' } });
    controls.forEach(({ selector, text }, index) =>
      fieldset.input.add(new Option(selector + ' · ' + visible(text), String(index))),
    );
    fieldset.input.value = suggest(controls, place, literal);
    return fieldset;
  }
  const result = pick('要改的位置', hint?.signal);
  const guard = pick('要保留的位置', hint?.neighbor, hint?.keep);
  const expect = field('预期文字', hint?.value ?? '', {
    max: 160,
    placeholder: '修改后应看到什么？',
  });
  const checkbox = (name, checked) => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = checked;
    return { input, wrap: el('label', input, el('span', name)) };
  };
  const reuse = hint && checkbox('以后按目标调整此位置的文字', !!result.read());
  const choices = writable.map((file) => ({ ...checkbox(file, file === page), file }));
  const checked = () => choices.filter((c) => c.input.checked).map((c) => c.file);
  const protection = sub('');
  const target = sub('');
  const selected = sub('');
  const progress = sub('');
  const paths = siteSteps(observation, ui, () => current() && input === ui.goal(), update);
  const staticTarget = h(
    'div',
    'site-static',
    h('div', 'row', result.wrap, expect.wrap),
    reuse?.wrap,
    target,
  );
  for (const message of [target, protection, selected, progress]) message.role = 'status';
  const source = h(
    'div',
    'site-source',
    h('div', 'site-root', el('strong', '已匹配工程'), el('code', root)),
    sub(options.site + '　→　' + page),
    el(
      'details',
      el('summary', '浏览器加载的 ' + files.length + ' 个文件与本机内容一致'),
      ...files.map((f) =>
        el('div', text(f.path + '　→　' + f.file), el('code', 'SHA-256　' + f.hash)),
      ),
    ),
  );
  const fields = h(
    'fieldset',
    'site-fields',
    el('legend', '检查内容与允许的修改'),
    input ? text(input, 'site-intent') : sub('先选出要改的位置和应保留的文字，接入后可填写需求。'),
    controls.some((c) => c.text.includes('\n'))
      ? sub('↵ 表示页面文字中的换行，核对时保留原换行。')
      : null,
    staticTarget,
    paths?.overview,
    paths
      ? sub('要核对操作后的结果？展开下方的试用区，试按按钮或查看详情，再选择保留或纠正。')
      : null,
    guard.wrap,
    protection,
    paths?.element,
    el(
      'fieldset',
      el('legend', '允许修改的文件'),
      h('div', 'site-files', ...choices.map((choice) => choice.wrap)),
      selected,
    ),
  );
  const program =
    (options.host === 'command'
      ? '本机命令'
      : options.host === 'claude'
        ? 'Claude Code'
        : 'Codex') +
    '　' +
    options.executable;
  const content = h(
    'section',
    'site-review',
    source,
    fields,
    h(
      'div',
      'site-program',
      text(program + (options.editor ? '　·　脚本 ' + options.editor : '')),
      sub('固定配置　' + config),
      options.save ? sub('新建方案　' + options.save) : sub('接入只在本次服务运行期间有效。'),
    ),
    text('确认只接入站点。启动程序、修改文件需另行授权。', 'site-consent'),
    progress,
  );
  const read = (field) => (field.read() ? controls[Number(field.read())] : null);
  function update() {
    const fixing = controls.length === 1 || paths?.correcting() || false;
    staticTarget.hidden = fixing;
    result.input.disabled = expect.input.disabled = fixing;
    if (reuse) reuse.input.disabled = fixing;
    const change = fixing ? null : read(result);
    const keep = read(guard);
    const protectedByPath = fixing && paths.protectedByPath() && !hint?.keep;
    guard.input.required = !protectedByPath;
    const same = change && change.text === expect.read();
    const place = reuse?.input.checked
      ? '「' + hint.signal + '」将对应此位置。以后按每次需求核对。'
      : '后续任务会检查相同的预期文字。';
    target.className = same ? 'warning' : 'sub';
    target.textContent = change
      ? change.selector +
        ' 当前显示「' +
        visible(change.text) +
        '」。' +
        (same ? '已满足本项预期，请确认是否还需要修改。' : place)
      : '选择需要改动的文字位置。';
    const conflict =
      (!fixing && keep && keep === change) || (hint?.keep && keep?.text !== hint.keep);
    protection.className = conflict ? 'warning' : 'sub';
    protection.textContent =
      fixing && conflict
        ? '请选择要保留的「' + hint.keep + '」所在的位置。'
        : fixing
          ? keep
            ? '初始页面仍须显示 ' + keep.selector + ' 的「' + visible(keep.text) + '」。'
            : protectedByPath
              ? '已用另一条操作保护原结果。初始文字可不选。'
              : '请选择初始保护文字，或另加一条保护路径。'
          : !keep
            ? hint?.keep
              ? '请选择显示「' + hint.keep + '」的位置。'
              : '选择另一个位置，核对其文字保持不变。'
            : keep === change
              ? '要保留的位置与要改的位置须分开。'
              : '保持 ' +
                keep.selector +
                ' 的「' +
                visible(keep.text) +
                '」不变。' +
                (conflict ? '与要求保留的「' + hint.keep + '」不符，请核对。' : '');
    selected.textContent = '已选 ' + checked().length + ' 个文件。交付后会检查有无超出范围的改动。';
  }
  fields.addEventListener('input', update);
  result.input.onchange = () => {
    if (reuse) reuse.input.checked = false;
    update();
  };
  update();

  function reject(control, message) {
    control.focus();
    control.setCustomValidity(message);
    control.reportValidity();
    control.setCustomValidity('');
    throw Error(message);
  }
  const { submit } = popup(
    '核对站点与检查',
    [content],
    '确认接入',
    async (form, submit) => {
      requireReceipt();
      if (!current() || input !== ui.goal()) throw Error('需求或工程已变化，请取消后重新核对。');
      const routes = paths?.request();
      if (routes === null) return false;
      if (controls.length === 1 && !routes?.correction) {
        paths.element.open = true;
        paths.element.querySelector('summary').focus();
        throw Error(
          '初始页面只有一个可保留的位置。请先试按按钮或展开详情，选出要纠正的值并加入验证。',
        );
      }
      if (!routes?.correction && !read(result)) reject(result.input, '请选择要改的位置。');
      if (!read(guard) && !(routes?.correction && routes.routes.length > 1 && !hint?.keep))
        reject(guard.input, '请选择要保留的位置。');
      if (!routes?.correction) {
        if (!expect.read()) reject(expect.input, '请填写预期文字。');
        if (hint && expect.read() !== hint.value)
          reject(
            expect.input,
            '本次目标要求「' + hint.value + '」。如需改变目标，请取消后修改原话。',
          );
        if (result.read() === guard.read()) reject(guard.input, '请另选一个要保留的位置。');
      }
      if (hint?.keep && read(guard)?.text !== hint.keep)
        reject(guard.input, '请核对需要保留的「' + hint.keep + '」。');
      if (!checked().length) reject(choices[0].input, '请至少选择一个允许改动的文件。');
      const request = {
        ticket,
        ...routes,
        ...(read(guard) ? { guard: Number(guard.read()) } : {}),
        writable: checked(),
        ...(routes?.correction
          ? {}
          : {
              result: Number(result.read()),
              expect: expect.read(),
              ...(reuse?.input.checked ? { taskLabel: hint.signal } : {}),
            }),
      };
      const dialog = form.closest('dialog');
      const cancel = submit.parentElement.querySelector('button[type=button]');
      const stay = (e) => e.preventDefault();
      dialog.addEventListener('cancel', stay);
      fields.disabled = cancel.disabled = true;
      progress.textContent = '正在重新核对文件并接入站点，请稍候…';
      form.querySelector('.error').textContent = '';
      try {
        const reply = await api('site/connect', request, 45000);
        const profile = reply?.delivery;
        if (
          reply?.ticket !== ticket ||
          reply.connected !== true ||
          reply.saved !== !!options.save ||
          profile?.root !== root ||
          profile.host !== options.host ||
          profile.taskLabel !== request.taskLabel ||
          profile.requireMatchingSite !== true ||
          (paths
            ? !paths.matches(profile, request.guard !== undefined)
            : profile.sitePaths?.length) ||
          (request.correction
            ? profile.checks.some((c) => c.id === 'web-result') ||
              profile.checks[0]?.id !== (request.guard === undefined ? 'web-path-1' : 'web-guard')
            : !!profile.correction ||
              profile.checks.find((c) => c.id === 'web-result')?.expect !== request.expect) ||
          profile.checks.find((c) => c.id === 'web-guard')?.expect !== controls[request.guard]?.text
        )
          throw Error('未能核实本次接入的回执。');
      } catch (err) {
        if (err.staleSession || err.status === 401 || err.status === 403) throw err;
        if (['SITE_STALE', 'SITE_CHANGED', 'SITE_CONNECTED', 'SITE_SAVE'].includes(err.code)) {
          submit.dataset.spent = '';
          throw err;
        }
        if (err.status >= 400 && err.status < 500 && err.code) {
          fields.disabled = false;
          throw err;
        }
        submit.dataset.spent = '';
        throw Error('接入状态尚未确认，请刷新查看是否已接入，不要重复提交。');
      } finally {
        dialog.removeEventListener('cancel', stay);
        cancel.disabled = false;
        progress.textContent = '';
      }
      if (!current() || !form.isConnected || !dialog.open) return false;
      dialog.close();
      await connected();
      return false;
    },
    { focusHeading: true },
  );
  // Typing an expectation must not implicitly authorize a binding.
  expect.input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
  };
  submit.setAttribute('aria-describedby', 'site-consent');
  content.querySelector('.site-consent').id = 'site-consent';
}
