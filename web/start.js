import { scopeFor, scopeSummary } from './decision.js';

// Keep one form. The outline is a projection of its current values, never
// a second draft to reconcile with an edited goal, trial or project checks.
export function arrangeStart({
  form,
  fields,
  groups,
  checks,
  profile,
  projectPanel,
  read,
  assessment,
  trial,
  note,
  preview,
  controls,
}) {
  const {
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
  } = controls;
  const actions = form.lastElementChild;
  const editor = el('details', el('summary', '编辑目标、检查和验证条件'));
  if (profile) projectPanel.remove();
  while (form.firstElementChild !== actions) editor.append(form.firstElementChild);
  const outline = h('section', 'goal-outline');
  const clues = el('div');
  const summary = el('div');
  const disposition = sub('');
  const paths = assessment.suggestions.slice(0, 3);
  const questions = assessment.intent.questions.filter((q) => q !== trial?.question);
  const scope =
    assessment.projectState === 'empty'
      ? '空目录'
      : assessment.projectState === 'unread'
        ? '未读到工程内容'
        : '静态定位';
  const sources = assessment.sources.length > 1;
  const location = (p) => (sources ? p.source + ' / ' : '') + p.path + ' · ' + p.line;
  const analysis = el(
    'details',
    el('summary', '查看工程线索与读取范围'),
    ...paths.map((p) => text(location(p) + '　' + p.reason)),
    ...assessment.gaps.map(sub),
    ...assessment.checks
      .slice(0, 4)
      .map((c) =>
        sub('未运行　' + (sources ? c.source + ' / ' : '') + c.cwd + '　' + c.argv.join(' ')),
      ),
    details('完整静态分析', assessment),
  );
  clues.append(
    line(tag(scope), el('strong', paths.length ? location(paths[0]) : assessment.next), analysis),
  );
  if (assessment.graph.partial || assessment.sources.some((s) => s.partial))
    clues.append(text('工程未读全，请核对遗漏的范围。', 'warning'));
  if (!paths.length && assessment.gaps.length) clues.append(sub(assessment.gaps[0]));
  for (const q of questions) clues.append(text(q, 'warning'));
  if (assessment.cases.some((c) => c.signal === 'general'))
    clues.append(text('只有通用建议。请补充实际输入和能判断对错的结果。', 'warning'));
  outline.append(clues, summary);
  if (profile) form.insertBefore(projectPanel, actions);
  form.insertBefore(outline, actions);
  form.insertBefore(editor, actions);
  form.insertBefore(disposition, actions);
  // A raw note describes the static assessment, never user changes to the form.
  // After an edit only a newly assessed or explicitly saved version can be shared.
  const proposed = scopeFor(read());
  const canContinue =
    note &&
    !trial &&
    (!profile || proposed.outcome !== 'delivery') &&
    ['outcome', 'edit', 'run'].every((key) => proposed[key] === assessment.intent.scope[key]);
  const quick = canContinue ? button('在当前会话继续', () => preview(note), 'main') : null;
  if (quick) {
    actions.firstElementChild.classList.remove('main');
    actions.prepend(quick);
  }
  const draw = () => {
    const goal = read();
    const request = scopeFor(goal);
    const mismatch = scopeMismatch(goal, request);
    const limited = request.outcome !== 'delivery';
    const scopeLine = text(mismatch || scopeSummary(request), mismatch ? 'warning' : '');
    scopeLine.dataset.currentScope = '';
    const items = [...fields.values()].map((f) => f());
    const required = items.filter((c) => c.category !== 'explore');
    const extra = items.filter((c) => c.category === 'explore');
    const challenge = extra.shift();
    const row = (c) =>
      h(
        'div',
        'outcome-row',
        tag(limited && c.category === 'required' ? '预期行为' : categories[c.category]),
        el('div', text(c.when), el('strong', c.expect)),
        sub(checkTypes[c.method]),
      );
    summary.replaceChildren(
      line(el('h2', goal.title), tag(finishLabel(goal, request))),
      goal.title !== goal.detail ? text(goal.detail) : '',
      goal.limit
        ? sub('本次范围上限 · ' + scopeLabels[goal.limit] + '。可返回修改原话重新选择。')
        : '',
      scopeLine,
      ...goal.restrictions.filter((s) => s !== goal.detail).map((s) => text('限制　' + s)),
      ...(limited
        ? [el('details', el('summary', '待核对的行为示例 · 未执行'), ...items.map(row))]
        : [...required.map(row), challenge ? row(challenge) : '']),
      !limited && extra.length
        ? el(
            'details',
            el('summary', '另有 ' + extra.length + ' 条探索建议，不影响验收'),
            ...extra.map(row),
          )
        : '',
      limited
        ? ''
        : sub(
            goal.combinations
              .map(
                (g) =>
                  (g.environment === 'local' ? '本机' : g.environment) +
                  ' · ' +
                  (g.consumer === 'user' ? '使用者' : g.consumer) +
                  ' · ' +
                  (g.data === 'personal-test' ? '个人测试数据' : g.data) +
                  '（' +
                  g.checks.length +
                  ' 项）',
              )
              .join('　/　') +
              '　·　观察有效期 ' +
              (goal.freshnessSeconds % 3600 === 0
                ? goal.freshnessSeconds / 3600 + ' 小时'
                : goal.freshnessSeconds + ' 秒'),
          ),
    );
    disposition.textContent = mismatch
      ? '请展开编辑区，核对原始目标、完成范围和边界后再保存。'
      : quick?.parentNode
        ? '查看并复制说明即可回到原会话，无需登记。需要跟进或验收时再保存。'
        : goal.pendingRule
          ? '规则尚未决定。可以保存工作，暂不能自动交付或接受。'
          : limited
            ? '保存后可交回原会话继续。此范围不会启动本机交付。'
            : profile
              ? '保存后可核对本机交付计划。启动程序需要单独授权。'
              : '保存后可交接给开发者或提交已有成果。不会启动程序。';
  };
  function dirty() {
    if (quick?.isConnected) {
      quick.remove();
      actions.firstElementChild.classList.add('main');
    }
    if (read().detail !== assessment.goal) clues.hidden = true;
    disposition.textContent = '请核对修改后的目标和检查。保存工作不会启动程序。';
  }
  editor.addEventListener('input', dirty);
  editor.addEventListener('change', dirty);
  editor.addEventListener('toggle', () => {
    outline.hidden = editor.open;
    if (!editor.open) draw();
  });
  form.addEventListener(
    'invalid',
    () => {
      editor.open = true;
    },
    true,
  );
  new MutationObserver(() => {
    dirty();
    if (!editor.open) draw();
  }).observe(checks, { childList: true });
  new MutationObserver(() => {
    dirty();
    if (!editor.open) draw();
  }).observe(groups, { childList: true });
  if (trial)
    document.getElementById('rehearsal')?.addEventListener('change', () => queueMicrotask(draw));
  draw();
}
