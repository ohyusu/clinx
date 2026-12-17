// Private preparation only. Never accept a credential, contact a destination,
// or promote the personal verdict into the team's independent review.
export function shareDialog(
  result,
  { el, h, text, sub, field, popup, button, actions, api, uid, categories },
) {
  const { work: w } = result;
  const id = (label, optional = false) => {
    const entry = field(label, '', { max: 96, optional });
    entry.input.pattern = '[a-zA-Z0-9][a-zA-Z0-9_.\\-]{0,95}';
    return entry;
  };
  const short = (label, placeholder) => field(label, '', { max: 240, placeholder });
  const origin = field('团队服务地址', '', { max: 2000, placeholder: 'https://team.example.org' });
  const project = id('目标项目编号');
  const work = id('新工作编号');
  const author = id('提交者账号');
  const reviewer = id('审阅账号，留空由团队认领', true);
  const title = short('团队工作名称', '例如，筛选后翻页');
  const goal = field('团队可见的复验目标', '', {
    rows: 2,
    max: 4000,
    placeholder: '说明如何到达该版本、操作边界和已知问题',
  });
  const environment = short('运行环境', '例如，测试环境 A');
  const consumer = short('使用端', '例如，桌面浏览器');
  const data = short('数据范围', '仅填获准共享的测试数据标识');
  const checks = el('div');
  const rows = new Map();
  const preview = el('section');
  preview.tabIndex = -1;
  let ticket = 0;
  function reset() {
    ticket++;
    preview.replaceChildren();
  }
  function add() {
    if (rows.size >= 80) throw Error('最多 80 项。');
    const when = field('操作', '', { max: 4000, rows: 2 });
    const expect = field('预期现象', '', { max: 4000, rows: 2 });
    const category = field('用途', 'required', { options: categories });
    const row = el('fieldset', el('legend', '复验项'), when.wrap, expect.wrap, category.wrap);
    if (rows.size)
      row.append(
        button(
          '移除此项',
          () => {
            rows.delete(row);
            row.remove();
            reset();
          },
          'ghost',
        ),
      );
    rows.set(row, () => ({ when: when.read(), expect: expect.read(), category: category.read() }));
    checks.append(row);
    reset();
    return when;
  }
  add();
  const requestId = uid();
  const { form } = popup(
    '准备团队复验',
    [
      sub('仅在本机准备。下载后需通过命令行明确批准。不要在这里填写凭证。'),
      text('本机工作 ' + w.work + ' · 第 ' + w.rev + ' 版 · 事件 #' + w.seq),
      sub(
        '另建独立审阅工作。不会复制本机目标、预览地址、观察和结论。团队会看到下列新内容、组件名及构建摘要。',
      ),
      el(
        'fieldset',
        el('legend', '交给谁'),
        origin.wrap,
        project.wrap,
        work.wrap,
        author.wrap,
        reviewer.wrap,
      ),
      el(
        'fieldset',
        el('legend', '让对方实际做什么'),
        title.wrap,
        goal.wrap,
        environment.wrap,
        consumer.wrap,
        data.wrap,
      ),
      sub(
        '只列出本次团队要人工复验的行为。至少有一个必验或保护项，其他组合和自动检查可用完整分享文件另行准备。',
      ),
      checks,
      actions(button('再加一项', () => add().input.focus(), 'ghost')),
      preview,
    ],
    '预览发送内容',
    async () => {
      reset();
      form.querySelector('.error').textContent = '';
      const current = ticket;
      let address;
      try {
        address = new URL(origin.read());
      } catch {
        throw Error('请填写完整的团队服务地址。');
      }
      if (
        address.username ||
        address.password ||
        address.pathname !== '/' ||
        address.search ||
        address.hash ||
        ![address.origin, address.origin + '/'].includes(origin.read()) ||
        !(
          address.protocol === 'https:' ||
          (address.protocol === 'http:' &&
            ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname))
        )
      )
        throw Error('请使用团队 HTTPS 根地址，不要包含工作路径、查询参数或凭证。');
      if (reviewer.read() === author.read()) throw Error('请由另一位成员独立复验。');
      const criteria = [...rows.values()].map((read, i) => ({
        id: 'case-' + (i + 1),
        subject: 'experience',
        method: 'review',
        ...read(),
      }));
      if (criteria.every((c) => c.category === 'explore'))
        throw Error('请保留至少一个必验或保护项。');
      const plan = {
        origin: address.origin,
        from: w.work,
        work: work.read(),
        destination: project.read(),
        requestId,
        label: title.read(),
        summary: goal.read(),
        goal: {
          title: title.read(),
          detail: goal.read(),
          finish: 'preview',
          restrictions: [],
          executor: author.read(),
          reviewer: reviewer.read() || null,
          independent: true,
          freshnessSeconds: 86400,
          checks: criteria,
          combinations: [
            {
              id: 'team',
              environment: environment.read(),
              consumer: consumer.read(),
              data: data.read(),
              checks: criteria.map((c) => c.id),
            },
          ],
        },
      };
      const value = await api('share/preview', { seq: w.seq, candidate: w.candidate, plan });
      if (current !== ticket || !form.isConnected) return false;
      if (
        value.source.project !== w.project ||
        value.source.work !== w.work ||
        value.source.sequence !== w.seq ||
        value.source.candidate !== w.candidate ||
        !/^[a-f0-9]{64}$/.test(value.digest) ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(w.project)
      )
        throw Error('本机工作已变，请重新核对。');
      const name = 'clinx-share-' + requestId + '-' + value.digest.slice(0, 12) + '.json';
      const command = 'clinx share --project ' + w.project + ' --file ' + name;
      const save = button('下载本机分享文件', () => {
        if (ticket !== current || !form.isConnected) return;
        const a = el('a');
        a.download = name;
        const url = URL.createObjectURL(
          new Blob([JSON.stringify(plan, null, 2) + '\n'], { type: 'application/json' }),
        );
        a.href = url;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
      preview.append(
        el('h3', '待复核 · 尚未发送'),
        text('发往 ' + plan.origin + ' / ' + plan.destination + ' · 工作 ' + plan.work),
        text(
          '审阅人 ' +
            (plan.goal.reviewer || '由团队认领') +
            ' · 观察有效期 24 小时 · 不含代码或制品文件',
        ),
        sub(
          '本机未解决反馈 ' +
            value.openLocalFeedback +
            ' 条，不会自动带入。需要让对方知道的问题请写入复验目标。',
        ),
        el(
          'details',
          el('summary', '完整发送内容，包括组件和摘要'),
          el('pre', JSON.stringify(value.send, null, 2)),
        ),
        sub(
          '下载的文件含本机工作编号，请留在本机。用同一工作区的命令行在下载目录复核，确认目的地、所有内容和摘要。',
        ),
        actions(save),
        el('pre', command + ' --json'),
        sub(
          '批准将创建团队工作。仅在核对完毕且已安全设置该团队的 CLINX_TOKEN 后执行。工作变化会使批准失效。',
        ),
        el('pre', command + ' --approve ' + value.digest + ' --json'),
        sub(
          '若提交中断，先在目标项目中查询回执 ' +
            requestId +
            '。确认成功后，让复验人用自己的权限打开团队工作 ' +
            plan.work +
            '。',
        ),
      );
      preview.focus();
      return false;
    },
    { focusHeading: true },
  );
  form.addEventListener('input', reset);
  form.addEventListener('change', reset);
}
