// Render the actual commands in the bound plan before any authorization.
// Test names and summaries alone may not describe a sequence of effects.
export function buttonReview(plan, { el, h, sub }) {
  const paths = plan.probes.flatMap((probe) =>
    probe.tests
      .filter(
        (t) =>
          t.kind === 'browser' &&
          t.steps.some((s) => s.action === 'button' || s.action === 'expand'),
      )
      .map((t) => ({ test: t, address: probe.base + t.path })),
  );
  if (!paths.length) return null;
  return h(
    'section',
    'card button-review',
    el(
      'strong',
      (paths.some(({ test }) => test.steps.some((s) => s.action === 'expand'))
        ? '交付后会重做操作并展开详情，共 '
        : '交付后会自动试按 ') +
        paths.length +
        ' 条路径',
    ),
    sub(
      '每条均从新页面开始。请确认这些操作适合重复，页面脚本可能产生影响。' +
        (plan.maxRepairs ? '每次重新交付都会再试。' : ''),
    ),
    el(
      'ol',
      ...paths.map(({ test, address }) =>
        el(
          'li',
          el(
            'strong',
            test.steps
              .map((s) => (s.action === 'expand' ? '展开' : '') + '「' + s.name + '」')
              .join(' → '),
          ),
          sub(address),
          ...test.assertions.map((item, i) =>
            sub(
              i +
                1 +
                '. ' +
                item.selector +
                (item.field ? ' · ' + item.field.join('.') + ' [' + item.valueType + ']' : '') +
                '　' +
                item.values.map((s) => '「' + s.replaceAll('\n', ' ↵ ') + '」').join('、'),
            ),
          ),
        ),
      ),
    ),
  );
}

// Render the original addresses verbatim so the file names match the plan
// and prompt, even when several projects contain the same relative path.
export function linkedScope(plan, { el, h, sub }) {
  if (!plan.links?.length) return null;
  const groups = [{ id: '', root: plan.root }, ...plan.links].map(({ id, root }) => ({
    id,
    root,
    files: [],
  }));
  const files = new Map(groups.map((group) => [group.id, group.files]));
  const sources = new Set(plan.build.components.flatMap((c) => c.source));
  for (const path of plan.writable) {
    const id = path.startsWith('@') ? path.slice(1, path.indexOf('/')) : '';
    files.get(id).push(path);
  }
  const file = (path) =>
    el(
      'li',
      plan.buildCommand ? h('span', 'caption', sources.has(path) ? '编辑' : '构建') : null,
      el('code', path),
    );
  return h(
    'section',
    'linked-scope',
    h('h3', '', '本次涉及 ' + groups.length + ' 个工程'),
    sub('主工程是程序的工作目录。只允许改动下列文件，其他文件须保持不变。'),
    plan.host.writeLinks?.length
      ? h(
          'p',
          'warning linked-host',
          '将 ' +
            plan.host.writeLinks.map((id) => '@' + id).join('、') +
            ' 加入本轮宿主可写目录。宿主按目录授权，Clinx 交付后再核对下列文件。',
        )
      : null,
    ...groups.map(({ id, root, files }) => {
      const row = h(
        'div',
        'linked-project',
        h(
          'div',
          'line',
          el('strong', id ? '关联工程 @' + id : '主工程'),
          h(
            'span',
            files.length ? 'linked-write' : 'linked-read',
            files.length ? '允许改动 ' + files.length + ' 个文件' : '仅核对，不允许改动',
          ),
        ),
        h('code', 'linked-directory', root),
        files.length ? el('ul', ...files.slice(0, 3).map(file)) : null,
        files.length > 3
          ? el(
              'details',
              el('summary', '其余 ' + (files.length - 3) + ' 个文件'),
              el('ul', ...files.slice(3).map(file)),
            )
          : null,
      );
      row.dataset.linkedRoot = id;
      return row;
    }),
  );
}

// Derive both the short view and the expandable plan from the same preview.
// A project check can exercise only part of the original request.
export function firstPlan(binding, ui) {
  const { el, h, text, sub, localPlanSummary, categories, finishLabels } = ui;
  const { work, plan } = binding.preview;
  const { goal } = work;
  const { host, buildCommand, maxRepairs } = plan;
  const linked = linkedScope(plan, ui);
  const entries = new Map(goal.checks.map((c) => [c.id, c]));
  const pairs = goal.combinations.flatMap((group) =>
    group.checks.map((id) => ({ group, check: entries.get(id) })),
  );
  const automatic = pairs.filter(({ check }) => check.method === 'automated');
  const manual = pairs.filter(
    ({ check }) => check.method === 'review' && check.category !== 'explore',
  );
  const explore = pairs.filter(
    ({ check }) => check.method === 'review' && check.category === 'explore',
  );
  const fold = (label, ...body) => el('details', el('summary', label), ...body);
  const criteria = (items) =>
    el(
      'ul',
      ...items.map(({ group, check }) =>
        el(
          'li',
          sub(group.id + ' · ' + categories[check.category]),
          text(check.when + ' → ' + check.expect),
        ),
      ),
    );
  const key = ['required', 'protect']
    .map((category) => automatic.find(({ check }) => check.category === category))
    .filter(Boolean);
  const row = (name, ...content) =>
    h('div', 'first-plan-row', el('dt', name), el('dd', ...content));
  const program = (spec) =>
    el(
      'div',
      el('code', spec.executable),
      spec.args.length ? el('pre', JSON.stringify(spec.args)) : null,
    );
  const rounds = maxRepairs
    ? '首次 1 轮，可自动修复最多 ' + maxRepairs + ' 轮'
    : '仅 1 轮，不自动修复';
  const executor =
    host.host === 'command'
      ? '本机命令'
      : (host.host === 'claude' ? 'Claude Code' : 'Codex') +
        (host.session ? ' · 沿用原会话' : ' · 新会话');
  const autoLabel = '请核对项目自动检查 ' + automatic.length + ' 项';
  const destinations = [...new Set(plan.probes.map((p) => p.base))];
  const tools = [
    ...new Set(
      plan.probes.flatMap((p) => p.tests.map((t) => (t.kind === 'browser' ? '浏览器' : 'HTTP'))),
    ),
  ];
  const limits = goal.restrictions.filter((value) => !goal.detail.includes(value));
  return h(
    'section',
    'first-plan',
    h('p', 'first-plan-goal', el('strong', goal.detail)),
    ui.narrowed
      ? text(
          '已按本次复现限定范围。只允许编辑勾选的 ' +
            binding.preview.prompt.writable.length +
            ' 个文件。' +
            (plan.buildCommand ? '构建程序可另行更新下列构建产物。' : '') +
            '本次选择不更改项目的默认方案。',
          'reproduce-bound',
        )
      : null,
    ui.profile?.requireMatchingSite
      ? sub('授权后会用浏览器重开站点并运行页面脚本。来源不符时不启动编辑程序。')
      : null,
    ui.profile?.correction
      ? sub(
          '纠正的是接入时看到的错误。开始前会对照当时的文件版本。若页面已变，请重新试按，再决定是否还需要修改。',
        )
      : null,
    ui.profile?.taskLabel
      ? text(
          entries.get('web-result').when +
            '。请确认这里就是「' +
            ui.profile.taskLabel +
            '」。本次按目标检查「' +
            entries.get('web-result').expect +
            '」，不修改项目方案或保护项。',
          'card',
        )
      : null,
    ...limits.map((value) => sub('限制　' + value)),
    linked,
    h(
      'dl',
      'first-plan-scope',
      linked ? null : row('工程', el('code', plan.root)),
      linked
        ? null
        : row(
            '允许改动',
            ...plan.writable.slice(0, 2).map((file) => el('div', el('code', file))),
            plan.writable.length > 2
              ? fold(
                  '另有 ' + (plan.writable.length - 2) + ' 个文件',
                  ...plan.writable.slice(2).map((file) => el('div', el('code', file))),
                )
              : null,
          ),
      row(executor, program(host)),
      buildCommand ? row('构建', program(buildCommand)) : null,
      host.session
        ? row(
            '会话标识',
            el('code', host.session),
            sub('会使用原会话已有的上下文，请先确认这次内容适合发到该会话。'),
          )
        : null,
      row(
        '执行上限',
        rounds,
        sub(
          '每轮编辑最多 ' +
            host.timeoutMs / 1000 +
            ' 秒 · 授权截止 ' +
            new Date(plan.expiresAt).toLocaleString('zh-CN', { hour12: false }),
        ),
      ),
    ),
    h(
      'div',
      'first-plan-checks',
      el('strong', autoLabel),
      sub(
        tools.join(' 与 ') +
          ' · ' +
          (destinations.length === 1
            ? destinations[0]
            : destinations.length + ' 个地址，详见完整计划'),
      ),
      el(
        'dl',
        ...key.map(({ check }) =>
          row(categories[check.category], check.when, ' → ', el('strong', check.expect)),
        ),
      ),
      automatic.length > key.length ? fold('查看全部自动检查', criteria(automatic)) : null,
    ),
    buttonReview(plan, ui),
    manual.length || explore.length
      ? fold(
          '待人工体验 ' +
            manual.length +
            ' 项' +
            (explore.length ? ' · 另有 ' + explore.length + ' 项探索建议' : ''),
          manual.length ? criteria(manual) : null,
          explore.length ? sub('以下建议不影响验收。') : null,
          explore.length ? criteria(explore) : null,
        )
      : null,
    fold(
      '查看完整计划、验证条件与发送内容',
      sub('目标范围　' + finishLabels[goal.finish] + '。请核对项目检查是否符合需求。'),
      h('div', 'delivery-summary', ...localPlanSummary(binding, true)),
      sub('工作登记请求 ' + binding.openRequest),
    ),
    text(
      '程序使用你的系统权限，可能外发数据并计费。Clinx 不设费用上限，越界改动只能事后检查。本次不授权验收或发布。',
      'warning',
    ),
  );
}
