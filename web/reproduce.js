import { consumerPanel } from './consumer.js';

const hashValue = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const checkId = (group, check) => group + '/' + check;
const states = new Map([
  ['pass', '通过'],
  ['fail', '失败'],
  ['unknown', '未确认'],
  ['conflict', '结果冲突'],
]);
const unique = (items) => Array.isArray(items) && new Set(items).size === items.length;
function ensure(value) {
  if (!value) throw Error('复现回执与目标、检查或工程范围不一致。请关闭后重新核对。');
}
function sameItems(items, expected, readKey) {
  ensure(Array.isArray(items) && items.length === expected.size);
  const seen = new Set();
  for (const item of items) {
    const key = readKey(item);
    ensure(expected.has(key) && !seen.has(key));
    seen.add(key);
  }
}
function current(ui, expiresAt) {
  ui.requireReceipt();
  if (!ui.current() || !ui.unchanged()) throw Error('输入或工程已变化，请关闭后重新核对。');
  if (!Number.isSafeInteger(expiresAt) || Date.now() >= expiresAt)
    throw Error('本次复现已过期，请关闭后重新核对。');
}
async function checkPreview({ approval, dossier: d }, person, goal, ui) {
  const profile = person.delivery;
  ensure(
    d &&
      hashValue(approval) &&
      (await ui.hash(d)) === approval &&
      typeof d.request === 'string' &&
      /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(d.request) &&
      d.goal === goal &&
      hashValue(d.tree) &&
      hashValue(d.candidate) &&
      ['actor', 'project', 'epoch'].every((key) => d.actor?.[key] === person[key]) &&
      ['root', 'links', 'writable', 'checks', 'combinations'].every((key) =>
        ui.same(d[key], profile[key]),
      ) &&
      typeof d.separateBuild === 'boolean' &&
      Array.isArray(d.build?.components) &&
      Array.isArray(d.probes),
  );
  const criteria = new Map(profile.checks.map((check) => [check.id, check]));
  const expected = new Map(
    profile.combinations.flatMap((group) =>
      group.checks.map((id) => [checkId(group.id, id), criteria.get(id)]),
    ),
  );
  sameItems(
    d.probes.flatMap((p) => p.tests.map((t) => checkId(p.combination, t.check))),
    expected,
    (key) => key,
  );
  current(ui, d.expiresAt);
  return expected;
}
function paired(report) {
  if (report.action !== 'trace-both') return;
  return report.checks.find((c) => {
    const i = c.inspection;
    return (
      c.state === 'fail' &&
      c.criterion.subject === 'web' &&
      c.criterion.category !== 'explore' &&
      i?.focus === 'request' &&
      ['absent', 'different'].includes(i.trace?.request) &&
      i.direct?.outcome === 'fail' &&
      Number.isSafeInteger(i.event) &&
      i.event > 0 &&
      i.event === i.direct.event &&
      i.direct.check === i.trace.direct &&
      report.checks.some(
        (d) =>
          d.state === 'fail' &&
          d.criterion.subject === 'api' &&
          d.criterion.category !== 'explore' &&
          d.combination === c.combination &&
          d.check === i.direct.check,
      )
    );
  });
}
async function checkReport({ report, digest }, d, approval, expected, ui) {
  ensure(
    report &&
      hashValue(digest) &&
      (await ui.hash(report)) === digest &&
      report.approval === approval &&
      typeof report.action === 'string' &&
      !!report.action &&
      ['goal', 'request', 'tree', 'candidate', 'expiresAt'].every((key) => report[key] === d[key]),
  );
  sameItems(report.checks, expected, (c) => {
    const key = checkId(c.combination, c.check);
    ensure(states.has(c.state) && ui.same(expected.get(key), c.criterion));
    if (c.initiator !== undefined)
      ensure(
        c.criterion.subject === 'web' && d.build.components.some((part) => part.id === c.initiator),
      );
    return key;
  });
  const { status, reason, edits, outputs, components } = report.recommendation;
  ensure(unique(components));
  const selected = d.build.components.filter((part) => components.includes(part.id));
  const sources = new Set(selected.flatMap((c) => c.source));
  const artifacts = new Set(d.build.components.map((c) => c.artifact));
  ensure(
    ['suggested', 'clear', 'uncertain'].includes(status) &&
      typeof reason === 'string' &&
      unique(edits) &&
      unique(outputs) &&
      selected.length === components.length &&
      (status === 'suggested'
        ? edits.length > 0 &&
          selected.length > 0 &&
          report.checks.some((c) => c.state === 'fail' && c.criterion.category === 'required') &&
          report.checks.every(
            (c) => c.state === 'pass' || (c.state === 'fail' && c.criterion.category !== 'protect'),
          )
        : !edits.length && !outputs.length && !components.length) &&
      edits.every(
        (file) =>
          d.writable.includes(file) &&
          (sources.has(file) ||
            (!d.separateBuild && selected.some((part) => part.artifact === file))),
      ) &&
      outputs.every(
        (file) =>
          d.separateBuild && artifacts.has(file) && d.writable.includes(file) && !sources.has(file),
      ) &&
      (report.action !== 'trace-both' || paired(report)),
  );
  current(ui, report.expiresAt);
}

// Never update person.delivery. The narrower operands apply to one first
// authorization only. Other entry points keep the full configured profile.
async function checkPlan(binding, receipt, d, chosen, profile, ui) {
  const { report, digest } = receipt;
  const { plan, prompt, tree } = binding.preview;
  const { outputs, edits } = report.recommendation;
  ensure(chosen.length && unique(chosen) && chosen.every((path) => edits.includes(path)));
  const writable = profile.writable.filter(
    (path) => chosen.includes(path) || outputs.includes(path),
  );
  const grants = profile.writeLinks?.filter((id) =>
    chosen.some((path) => path.startsWith('@' + id + '/')),
  );
  const narrow = { ...profile, writable, writeLinks: grants?.length ? grants : undefined };
  const proof = prompt.reproduction;
  ensure(
    tree === d.tree &&
      plan.expiresAt === d.expiresAt &&
      proof?.request === d.request &&
      proof.digest === digest &&
      proof.candidate === d.candidate &&
      proof.action === report.action &&
      ['root', 'links', 'build', 'probes', 'browser'].every((k) => ui.same(d[k], plan[k])) &&
      !!plan.buildCommand === d.separateBuild &&
      ui.same(
        prompt.writable,
        writable.filter((path) => chosen.includes(path)),
      ),
  );
  return ui.verify(binding, narrow);
}

function operation(step) {
  const control = step.reviewed?.label
    ? '「' + step.reviewed.label + '」 (' + step.selector + ')'
    : step.selector;
  switch (step.action) {
    case 'button':
      return '点击「' + step.name + '」';
    case 'expand':
      return '展开「' + step.name + '」';
    case 'wait':
      return '等待 ' + step.selector;
    case 'click':
      return '点击 ' + control;
    case 'select':
      return '在 ' + control + ' 选择「' + step.value + '」';
    case 'fill':
      return '在 ' + step.selector + ' 填入「' + step.value + '」';
    case 'press':
      return '在 ' + step.selector + ' 按键 ' + step.key;
    default:
      throw Error('无法核对页面操作，请检查项目方案。');
  }
}
function preview(d, expected, { el, h, text, sub, details, date }) {
  return h(
    'section',
    'reproduce-preview',
    text(d.goal, 'first-plan-goal'),
    sub('按当前文件和服务运行 ' + expected.size + ' 项检查。不登记工作，不启动编辑或构建程序。'),
    ...d.probes.map((p) =>
      h(
        'section',
        'reproduce-group',
        el('strong', p.combination + ' · ' + p.base),
        sub('本机资源　' + [...new Set(p.bindings.map((b) => b.path))].join('、')),
        ...p.tests.map((test) => {
          const c = expected.get(checkId(p.combination, test.check));
          return h(
            'div',
            'reproduce-check',
            text(c.when + ' → ' + c.expect),
            sub((test.kind === 'http' ? 'GET ' : '浏览器打开 ') + test.path),
            test.steps?.length ? text(test.steps.map(operation).join(' → ')) : null,
            test.expectedRequest ? sub('对照请求　' + test.expectedRequest) : null,
            test.visit
              ? sub(
                  '初次加载　' +
                    test.visit.initial +
                    (test.visit.selection ? '　·　选择时　' + test.visit.selection : '') +
                    (test.steps.some((s) => s.action === 'select') ? '　·　应保留筛选条件' : ''),
                )
              : null,
            test.outcome
              ? text(
                  '先核对请求、响应与页面，再点「' +
                    test.outcome.button.label +
                    '」 (' +
                    test.outcome.button.selector +
                    ')。预期 ' +
                    test.outcome.selector +
                    ' 显示 ' +
                    JSON.stringify(test.outcome.values),
                )
              : null,
          );
        }),
      ),
    ),
    text(
      '每项检查前后还会用 GET 核对运行版本。浏览器检查访问本组全部绑定资源，HTTP 检查访问对应资源。请仅使用可信、可重复操作的本机环境。访问服务和运行页面脚本可能产生影响，停止不能撤销已发生的操作。',
      'warning',
    ),
    el(
      'details',
      el('summary', '核对 ' + (1 + d.links.length) + ' 个工程与检查程序'),
      sub('主工程　' + d.root),
      ...d.links.map((l) => sub('@' + l.id + '　' + l.root)),
      d.browser ? sub('浏览器　' + d.browser) : null,
      details('完整检查与文件清单', { build: d.build, probes: d.probes }),
    ),
    sub('本次复现有效至 ' + date(d.expiresAt)),
  );
}

function expire(form, submit, ui, expiresAt) {
  const timer = setTimeout(
    () => {
      if (!form.isConnected || !ui.modal.open) return;
      submit.dataset.spent = '';
      submit.disabled = true;
      form.querySelector('.error').textContent = '本次复现已过期，请关闭后重新核对。';
    },
    Math.max(0, expiresAt - Date.now()),
  );
  // A close event for the previous dialog may arrive after its replacement opens.
  function closed() {
    if (ui.modal.open && form.isConnected) return;
    clearTimeout(timer);
    ui.modal.removeEventListener('close', closed);
  }
  ui.modal.addEventListener('close', closed);
}
function resultHeading({ checks, action, recommendation }, probes, both) {
  if (recommendation.status === 'clear') return '未复现问题';
  if (recommendation.status === 'uncertain') {
    const failed = checks.filter((c) => c.criterion.category !== 'explore' && c.state === 'fail');
    if (action === 'check-components' || checks.some((c) => c.inspection?.focus === 'components'))
      return failed.length ? '已有检查失败，部分运行版本尚未核实' : '运行版本尚未核实';
    const unresolved = failed.some((c) => {
      if (c.inspection?.focus !== 'request' || c.inspection.trace?.request !== 'different')
        return false;
      const probe = probes.find(
        (p) => p.combination === c.combination && p.tests.some((t) => t.check === c.check),
      );
      const assets = probe?.bindings.filter((b) => b.kind === 'asset');
      const page = probe?.tests.find((t) => t.check === c.check)?.path;
      return assets?.length > 1 && !assets.some((b) => b.path !== page && b.id === c.initiator);
    });
    if (unresolved) return '已复现请求错误，尚未确定发起请求的脚本';
    if (!failed.length) return '现有检查不足以确定修改范围';
    if (!both) return '已有检查失败，尚不能确定修改范围';
  }
  return both ? '页面请求与接口直连均未通过' : '已复现问题';
}
function results(receipt, d, person, ui, selection = receipt.report.recommendation.edits) {
  const { el, h, text, sub, popup, api, modal } = ui;
  const { report, digest } = receipt;
  const { status, edits, outputs, reason, components } = report.recommendation;
  const suggest = status === 'suggested';
  const both = paired(report);
  const headline = resultHeading(report, d.probes, !!both);
  const boxes = edits.map((file) => {
    const box = el('input');
    box.type = 'checkbox';
    box.checked = selection.includes(file);
    const label = el('label', box, el('code', file));
    label.dataset.reproduceFile = file;
    return { file, box, label };
  });
  const read = () => boxes.filter((x) => x.box.checked).map((x) => x.file);
  const count = sub('');
  count.role = 'status';
  const choice = suggest
    ? h(
        'fieldset',
        'reproduce-choices',
        el('legend', d.separateBuild ? '建议修改的源文件' : '建议修改的文件'),
        text(reason),
        components.length ? sub('涉及组件　' + components.join('、')) : null,
        ...boxes.map((x) => x.label),
        outputs.length ? text('构建程序另可更新　' + outputs.join('、')) : null,
        count,
        sub('可取消勾选以缩小范围。下一步只核对计划，另行授权才会编辑。'),
      )
    : null;
  const row = (c) => {
    const line = h(
      'div',
      'reproduce-check',
      h(
        'div',
        'line',
        el('strong', c.criterion.when),
        h(
          'span',
          'tag ' + (c.state === 'pass' ? 'good' : c.state === 'fail' ? 'bad' : ''),
          states.get(c.state),
        ),
      ),
      sub('预期　' + c.criterion.expect),
      sub(checkId(c.combination, c.check)),
      c.initiator ? sub('发起请求的组件　' + c.initiator) : null,
      c !== both ? consumerPanel(c, { h, open: false }) : null,
    );
    line.dataset.reproduceCheck = checkId(c.combination, c.check);
    line.dataset.checkState = c.state;
    return line;
  };
  const passed = report.checks.filter((c) => c.state === 'pass');
  const other = report.checks.filter((c) => c.state !== 'pass');
  const content = h(
    'section',
    'reproduce-result',
    el('h3', headline),
    sub(
      [...states]
        .map(([key, name]) => [name, report.checks.filter((c) => c.state === key).length])
        .filter(([, n]) => n)
        .map(([name, n]) => name + ' ' + n)
        .join('　·　'),
    ),
    both ? consumerPanel(both, { h, both: true, open: false }) : null,
    !suggest ? text(reason, status === 'uncertain' ? 'warning' : '') : null,
    choice,
    ...other.map(row),
    passed.length
      ? el('details', el('summary', '已通过 ' + passed.length + ' 项'), ...passed.map(row))
      : null,
    sub('以上是本次现场观察，尚未登记工作或授权修改。'),
  );
  content.dataset.reproduceStatus = status;
  const { form, submit } = popup(
    '复现结果',
    [content],
    '核对本次修改',
    async (f, go) => {
      if (!suggest || go.hasAttribute('data-spent')) return false;
      current(ui, report.expiresAt);
      const chosen = read();
      if (!chosen.length) throw Error('请至少保留一个要编辑的文件。');
      choice.disabled = true;
      go.textContent = '正在核对…';
      try {
        const binding = await api('delivery/reproduce-plan', {
          request: report.request,
          approval: report.approval,
          digest,
          edits: chosen,
        });
        if (!f.isConnected || !modal.open || !ui.current()) return false;
        const permit = await checkPlan(binding, receipt, d, chosen, person.delivery, ui);
        if (!f.isConnected || !modal.open || !ui.current()) return false;
        current(ui, report.expiresAt);
        ensure(ui.same(chosen, read()));
        modal.close();
        ui.review(binding, permit, {
          expiresAt: report.expiresAt,
          back: () => {
            current(ui, report.expiresAt);
            results(receipt, d, person, ui, chosen);
          },
        });
      } catch (e) {
        go.dataset.spent = '';
        throw e;
      } finally {
        choice.disabled = false;
        go.textContent = '核对本次修改';
      }
      return false;
    },
    { focusHeading: true },
  );
  if (!suggest) {
    submit.parentElement.querySelector('button[type=button]').textContent = '关闭';
    submit.disabled = true;
    submit.remove();
    return;
  }
  function update() {
    const n = read().length;
    count.textContent = n ? '已选 ' + n + ' 个文件。' : '请至少保留一个文件，或取消。';
    submit.disabled = !n || submit.hasAttribute('data-spent');
  }
  choice.addEventListener('change', update);
  update();
  expire(form, submit, ui, report.expiresAt);
}

export async function reproduce(goal, person, ui) {
  const { api, button, popup, sub, modal } = ui;
  const reply = await api('delivery/reproduce-preview', { goal });
  if (!ui.current() || modal.open) return;
  const expected = await checkPreview(reply, person, goal, ui);
  if (!ui.current() || modal.open) return;
  const { dossier: d, approval } = reply;
  const ids = { request: d.request, approval };
  const status = sub('');
  status.role = 'status';
  let sent = false,
    stopping = false;
  const stop = button(
    '停止复现',
    async () => {
      if (!sent || stopping) return;
      stopping = true;
      status.textContent = '正在请求停止复现…';
      try {
        const receipt = await api('delivery/reproduce-stop', ids);
        ensure(receipt.request === d.request && receipt.stopping === true);
        status.textContent = '已请求停止。已经发生的操作无法撤销。';
        submit.dataset.spent = '';
        submit.disabled = true;
        stop.remove();
      } catch (e) {
        stopping = false;
        status.textContent = '停止结果未确认，请核对原请求。';
        throw e;
      }
    },
    'ghost',
  );
  let consent, rule;
  if (d.rule) {
    const c = d.rule.custom;
    ensure(
      d.rule.topic === 'filters' &&
        d.rule.option === 'custom' &&
        c &&
        ['when', 'expect', 'protectWhen', 'protectExpect'].every(
          (k) => typeof c[k] === 'string' && c[k].trim(),
        ),
    );
    consent = ui.el('input');
    consent.type = 'checkbox';
    rule = ui.h(
      'section',
      'reproduce-check',
      ui.el('strong', '选择条件后，需要另点应用吗？'),
      ui.text(c.when + '。' + c.expect),
      ui.text(c.protectWhen + '。' + c.protectExpect),
      ui.el('label', consent, ui.el('span', '本次直接按这两条操作核对，无须另点应用')),
      sub('如果需要先应用条件、保留草稿或适用其他规则，请取消并在建议中确认。'),
    );
  }
  const running = ui.actions(status);
  const { form, submit } = popup(
    '核对复现范围',
    [...(rule ? [rule] : []), preview(d, expected, ui), running],
    '只复现，不修改',
    async (f, go) => {
      current(ui, d.expiresAt);
      if (consent) {
        ensure(consent.checked);
        consent.disabled = true;
      }
      const query = sent;
      sent = true;
      go.dataset.spent = '';
      const cancel = go.parentElement.querySelector('button[type=button]');
      const stay = (e) => e.preventDefault();
      modal.addEventListener('cancel', stay);
      cancel.disabled = true;
      f.querySelector('.error').textContent = '';
      go.textContent = query ? '正在查询…' : '正在复现…';
      status.textContent = query ? '只查询原请求，不重复执行检查。' : '正在运行已核对的检查…';
      if (!stopping) running.append(stop);
      let receipt;
      try {
        receipt = await api(
          query ? 'delivery/reproduce-result' : 'delivery/reproduce',
          !query && consent ? { ...ids, acceptRule: true } : ids,
          Math.min(310000, Math.max(15000, d.expiresAt - Date.now() + 5000)),
        );
      } catch (e) {
        if (e.staleSession || e.status === 401 || e.status === 403) throw e;
        if (!f.isConnected || !ui.current()) return false;
        if (e.status >= 400 && e.status < 500 && e.code) {
          if (e.code !== 'NOT_STARTED') stop.remove();
          status.textContent =
            e.code === 'NOT_STARTED' ? '可点停止复现，使未送达的请求失效。' : '本次未进入编辑。';
          go.textContent = '复现未完成';
          throw e;
        }
        status.textContent =
          '暂未收到完整结果，原请求可能仍在运行。不会自动重试。关闭窗口不会停止复现。请求号 ' +
          d.request;
        cancel.textContent = '关闭';
        go.textContent = '查询原复现结果';
        if (!stopping && Date.now() < d.expiresAt) delete go.dataset.spent;
        return false;
      } finally {
        modal.removeEventListener('cancel', stay);
        cancel.disabled = false;
      }
      stop.remove();
      go.textContent = '已运行检查';
      status.textContent = '';
      if (!f.isConnected || !ui.current() || !modal.open) return false;
      if (stopping) {
        status.textContent = '已请求停止，未进入编辑。';
        return false;
      }
      await checkReport(receipt, d, approval, expected, ui);
      if (!f.isConnected || !ui.current() || !modal.open) return false;
      modal.close();
      results(receipt, d, person, ui);
      return false;
    },
    { focusHeading: true },
  );
  if (consent) {
    const input = consent;
    submit.disabled = true;
    input.onchange = () => {
      submit.disabled =
        !input.checked || submit.hasAttribute('data-spent') || Date.now() >= d.expiresAt;
    };
  }
  expire(form, submit, ui, d.expiresAt);
}

// The trial stores parameter names, never response bodies or actual values.
function beforeLabel(diff, subject) {
  const missing = diff.missing ?? [],
    changed = diff.changed ?? [];
  for (const names of [missing, changed])
    ensure(
      Array.isArray(names) &&
        names.length <= 8 &&
        names.every(
          (s) =>
            typeof s === 'string' && /^(?:[A-Za-z_][A-Za-z0-9_.-]{0,47}|#[1-9][0-9]{0,2})$/.test(s),
        ),
    );
  if (subject === 'api') return '接口直连失败';
  if (diff.focus === 'request') {
    const reasons = [];
    if (missing.length) reasons.push('缺少 ' + missing.join('、'));
    if (changed.length) reasons.push('参数 ' + changed.join('、') + ' 不符');
    return '页面请求' + (reasons.join('，') || '未通过');
  }
  if (diff.focus === 'response') return '页面收到的响应不符';
  if (diff.focus === 'render') return '页面显示不符';
  if (diff.focus === 'selection') return '原先选择的筛选条件未保留';
  if (diff.focus === 'outcome') return '页面符合预期，点开后的结果不符';
  return '检查未通过';
}

function roundFacts(job, last, w) {
  // A later attempted repair can leave the previous complete round as the last record.
  ensure(job.actions.at(-1)?.round === last.round && job.actions.at(-1)?.kind === 'probe');
  const records = new Set();
  for (const a of job.actions) {
    if (a.round !== last.round || a.kind !== 'probe') continue;
    const receipt = job.observations.find((o) => o.id === a.id)?.receipt;
    ensure(
      receipt?.type === 'record' &&
        receipt.requestId === a.id &&
        receipt.actor === job.actor &&
        receipt.work === w.work &&
        receipt.rev === w.rev &&
        receipt.window === w.window &&
        receipt.candidate === w.candidate &&
        Number.isSafeInteger(receipt.seq) &&
        receipt.seq > 0 &&
        receipt.seq <= w.seq,
    );
    records.add(receipt.seq);
  }
  return records;
}

// A completed delivery is comparable only to this exact work snapshot.
// Keep the manual verdict outside the automatic check comparison.
export async function reproduceComparison(
  job,
  result,
  { el, h, sub, text, tag, hash, needsExperience },
) {
  const before = job.reproduction;
  if (!before || job.state === 'running') return;
  const panel = h('section', 'reproduce-comparison', el('h4', '修改前 → 本轮检查'));
  const { work: w, cells } = result;
  const key = (c) => checkId(c.combination, c.check);
  try {
    const last = job.rounds.at(-1);
    const current = job.current;
    ensure(
      ['blocked', 'ready-for-review'].includes(job.state) &&
        job.stillCurrent === true &&
        result.complete === true &&
        !w.pending &&
        !w.archived &&
        !w.goal.pendingRule &&
        job.project === w.project &&
        job.work === w.work &&
        job.revision === w.rev &&
        current.rev === w.rev &&
        !current.pending &&
        hashValue(w.candidate) &&
        current.candidate === w.candidate &&
        last.candidate === w.candidate &&
        hashValue(before.candidate) &&
        before.candidate !== w.candidate &&
        hashValue(before.digest) &&
        typeof before.request === 'string' &&
        !!before.request &&
        ['action', 'evidence', 'accepted', 'ready'].every((k) => result[k] === current[k]) &&
        hashValue(result.evidence) &&
        last.round === job.rounds.length - 1 &&
        last.action === result.action &&
        last.decision === (await hash([w.seq, result.evidence])),
    );
    const records = roundFacts(job, last, w);
    const currentCells = new Map(cells.map((c) => [key(c), c]));
    ensure(cells.length === currentCells.size);
    sameItems(last.checks, currentCells, (c) => {
      const row = currentCells.get(key(c));
      ensure(
        row &&
          c.category === row.criterion.category &&
          row.criterion.id === c.check &&
          c.state === row.state &&
          Array.isArray(c.references) &&
          c.references.length === row.facts.length &&
          row.facts.every((f, index) => f.reference === c.references[index]),
      );
      return key(c);
    });
    ensure(before.differences.length && unique(before.differences.map(key)));
    const rows = before.differences.map((diff) => {
      const row = currentCells.get(key(diff));
      ensure(
        row &&
          row.criterion.method === 'automated' &&
          row.criterion.category !== 'explore' &&
          ['pass', 'fail'].includes(row.state) &&
          row.facts.length &&
          row.facts.every(
            (f) =>
              records.has(f.event) &&
              f.method === 'automated' &&
              hashValue(f.reference) &&
              key(f) === key(row) &&
              f.rev === w.rev &&
              f.window === w.window &&
              f.candidate === w.candidate &&
              f.outcome === row.state,
          ),
      );
      const passed = row.state === 'pass';
      return h(
        'div',
        'line',
        el(
          'div',
          el('strong', '修改前 · ' + beforeLabel(diff, row.criterion.subject)),
          row.criterion.subject === 'web' &&
            row.facts.length === 1 &&
            row.facts[0].consumer?.outcome
            ? sub(
                '本轮 · ' +
                  ({
                    skipped: '前置检查未通过，未点开',
                    unknown: '点开后的结果未确认',
                    matched: '已核对列表，点开后的结果符合预期',
                    different: '列表检查已通过，点开后的结果不符',
                  }[row.facts[0].consumer.outcome] ?? '请核对当前记录'),
              )
            : null,
          sub(key(row)),
        ),
        tag(passed ? '本轮通过' : '本轮未通过', passed ? 'good' : 'bad'),
      );
    });
    panel.dataset.comparison = 'current';
    panel.append(...rows.slice(0, 3));
    if (rows.length > 3)
      panel.append(
        el('details', el('summary', '其余 ' + (rows.length - 3) + ' 项'), ...rows.slice(3)),
      );
    panel.append(
      sub(
        cells.some(needsExperience)
          ? '以上仅比较原先失败的自动检查。仍需人工体验和验收。'
          : '仅比较原先失败的自动检查，验收结论请看当前工作。',
      ),
    );
  } catch {
    panel.dataset.comparison = 'unknown';
    panel.append(
      text('未能比较。本轮记录不完整、结果未确认或当前版本已变化。请以当前逐项结果为准。'),
    );
  }
  return panel;
}
