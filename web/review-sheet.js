// A result object belongs to one rendering of a single work detail. A refresh,
// new route or new login gets a new object, even for the very same candidate.
let drafts = new WeakMap();
globalThis.addEventListener?.('pagehide', () => {
  drafts = new WeakMap();
});

export function reviewSheet(
  result,
  {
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
  },
) {
  const { work: w, cells } = result;
  const route = location.hash;
  const binding = (me, view) =>
    JSON.stringify([
      me.project,
      me.actor,
      me.epoch,
      view.work.project,
      target(view.work),
      view.work.assigned,
      view.recipientEpoch,
      view.evidence,
      view.complete,
      view.cells.map((c) => [c.combination, c.check, c.cellEvidence, c.state]),
    ]);
  const version = binding(user, result);
  const progress = h('p', 'sub');
  const notice = h('p', 'sub');
  progress.role = notice.role = 'status';
  const choices = actions();
  const rows = cells.map((c) => {
    const options = { '': '暂不判断', reject: '需修改' };
    if (result.complete && c.state === 'pass' && !result.issues.some((i) => !i.resolved))
      options.accept = '接受此项';
    const stance = field('意见', '', { options, optional: true });
    const reason = field('依据', '', {
      rows: 2,
      max: 4000,
      optional: true,
      placeholder: '写下观察和判断理由',
    });
    reason.input.autocomplete = stance.input.autocomplete = 'off';
    stance.input.onchange = update;
    const group = el(
      'fieldset',
      el('legend', c.combination + ' · ' + c.criterion.when),
      text(c.criterion.expect),
      sub(categories[c.criterion.category] + ' · ' + stateLabels[c.state]),
      ...cellObservations(c, true),
      stance.wrap,
      reason.wrap,
    );
    return { c, group, stance, reason };
  });
  let busy = false,
    stale = false;
  function update() {
    for (const row of rows) row.reason.input.required = !!row.stance.read();
    const count = rows.filter((r) => r.stance.read()).length;
    progress.textContent =
      '本次提交 ' + count + ' / ' + rows.length + ' 项。未选项不提交，不改变已有决定。';
  }
  function block() {
    drafts.delete(result);
    stale = true;
    choices.replaceChildren();
    save.remove();
    for (const row of rows) row.group.disabled = true;
    confirm.disabled = true;
    confirm.dataset.spent = '';
    notice.textContent = '身份、工作或证据已变化，暂存已失效。请重新读取工作。';
    notice.scrollIntoView({ block: 'nearest' });
  }
  const active = () => form.isConnected && dialog.open && location.hash === route;
  async function restore() {
    const draft = drafts.get(result);
    if (!draft || busy || stale || confirm.disabled) return;
    const changed = () => rows.some((r) => r.reason.read() || r.stance.read());
    if (changed()) throw Error('恢复不会覆盖输入。请先保留当前内容并清空表单。');
    busy = true;
    confirm.disabled = true;
    save.disabled = true;
    notice.textContent = '正在核对审阅权限和本版证据…';
    try {
      const [me, latest] = await Promise.all([
        api('me'),
        api('works/' + encodeURIComponent(w.work) + '/result'),
      ]);
      if (!active() || drafts.get(result) !== draft) return;
      if (
        !latest.mayReview ||
        latest.work.pending ||
        latest.work.archived ||
        version !== draft.version ||
        binding(me, latest) !== version
      )
        return block();
      if (changed()) {
        notice.textContent = '已保留核对期间的输入，未恢复暂存。';
        return;
      }
      rows.forEach(({ reason }, i) => (reason.input.value = draft.reasons[i]));
      notice.textContent = '已恢复依据。请核对后逐项选择意见。';
      rows.find((r) => r.reason.read())?.stance.input.focus();
    } catch (error) {
      if (!active()) return;
      if ([401, 403, 404].includes(error.status)) {
        block();
        throw error;
      }
      notice.textContent = '暂时无法核对权限和证据，未恢复。可稍后重试。';
    } finally {
      busy = false;
      if (!stale && active()) {
        confirm.disabled = false;
        save.disabled = false;
      }
    }
  }
  const save = button('暂存依据并关闭', () => {
    if (!active() || busy || stale || confirm.disabled) return;
    const reasons = rows.map((r) => r.reason.read());
    if (!reasons.some(Boolean)) throw Error('请先写下需要暂存的依据。');
    drafts.set(result, { version, reasons });
    dialog.close();
  });
  if (drafts.has(result)) {
    notice.textContent = '本页有暂存依据。再次暂存将替换原内容。';
    choices.append(
      button('恢复暂存依据', restore),
      button(
        '丢弃暂存',
        () => {
          drafts.delete(result);
          choices.replaceChildren();
          notice.textContent = '已丢弃暂存，当前输入未变。';
        },
        'ghost',
      ),
    );
  }
  update();
  const { form, submit: confirm } = popup(
    '逐项审阅本版',
    [
      text(w.goal.title + ' · 目标 r' + w.rev + ' · 观察轮次 ' + w.window),
      sub('选择意见即纳入提交，每项需填写依据。证据通过仍须独立判断。'),
      sub('只暂存依据，不保存意见。仅在当前详情页有效，离开或刷新即清除。取消不会暂存。'),
      notice,
      choices,
      ...rows.map((r) => r.group),
      progress,
      actions(save),
    ],
    '提交已选意见',
    async () => {
      if (!active() || busy || stale) return false;
      const opinions = rows
        .filter((r) => r.stance.read())
        .map(({ c, stance, reason }) => {
          if (!reason.read()) {
            reason.input.focus();
            throw Error('请为所选意见填写依据。');
          }
          return {
            ...keyOf(c),
            ...(c.cellEvidence ? { cellEvidence: c.cellEvidence } : {}),
            stance: stance.read(),
            reason: reason.read(),
          };
        });
      if (!opinions.length) throw Error('请明确选择至少一项意见。');
      const done = await submit({
        type: 'review',
        ...target(w),
        evidence: result.evidence,
        opinions,
      });
      if (done !== false) drafts.delete(result);
      return done;
    },
    { focusHeading: true },
  );
  const dialog = form.closest('dialog');
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open) form.remove();
    },
    { once: true },
  );
}
