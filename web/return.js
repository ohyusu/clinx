// Reopening a work item does not enable a host. The personal read path uses
// only the current project, work and optional request. No plan is transferred.
const id = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value);
const hash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const check = (valid) => {
  if (!valid) throw Error('记录与请求不符或不完整，请保留原请求，在启动交付的环境中核对。');
};

export function deliveryMarker(user, work) {
  const key = 'delivery:' + JSON.stringify([user.project, user.actor, work]);
  return {
    get() {
      const value = sessionStorage.getItem(key);
      if (!value) return;
      let parsed;
      try {
        parsed = JSON.parse(value);
      } catch {
        throw Error('原交付提示不完整，请在启动环境中核对。');
      }
      check(id(parsed?.request) && hash(parsed?.approval));
      return parsed;
    },
    save({ request, approval }) {
      check(id(request) && hash(approval));
      sessionStorage.setItem(key, JSON.stringify({ request, approval }));
    },
    clear(request) {
      if (this.get()?.request === request) sessionStorage.removeItem(key);
    },
  };
}

export function checkDelivery(data, user, w, pending) {
  const job = data?.delivery;
  check(
    typeof data?.live === 'boolean' &&
      typeof data?.canStop === 'boolean' &&
      (!data.canStop || data.live),
  );
  if (job === null) {
    check(!data.live && !pending);
    return;
  }
  check(
    job?.project === user.project &&
      job.project === w.project &&
      job.work === w.work &&
      job.actor === user.actor &&
      id(job.request) &&
      hash(job.approval) &&
      positive(job.revision) &&
      ['unknown', 'running', 'blocked', 'ready-for-review', 'released'].includes(job.state) &&
      (!data.live || job.state === 'running') &&
      Array.isArray(job.actions) &&
      Array.isArray(job.observations) &&
      Array.isArray(job.rounds) &&
      (!pending || (job.request === pending.request && job.approval === pending.approval)),
  );
}

export function recoveryCommand(work, request) {
  check(id(work.work) && id(work.project) && (!request || id(request)));
  return (
    'clinx deliver recovery ' +
    work.work +
    ' --project ' +
    work.project +
    (request ? ' --request ' + request : '')
  );
}

const kind = { host: '宿主执行', build: '构建', deliver: '登记成果', probe: '复验' };
const stepState = {
  unconfirmed: '待核对',
  recorded: '已记录',
  completed: '已完成',
  failed: '失败',
  cancelled: '已请求停止',
  'timed-out': '超时',
  'output-limit': '超出输出上限',
  waiting: '等候决定',
  running: '最后记录为执行中',
  unknown: '结果未明',
  conflict: '资源冲突',
};
const responseState = {
  saved: '已保存决定，尚未确认领取',
  claimed: '已领取决定，仍需核对实际效果',
  waiting: '问题等待答复，请回到启动交付的窗口核对',
};
const nextStep = {
  'inspect-operation': '请先查原操作回执，并核对已发生的改动。暂勿重新发起。',
  'inspect-execution': '请在原环境核对工具、进程与文件。暂勿重新发起。',
  'inspect-changes': '请先对照本机文件和已有成果，确认哪些步骤已生效。',
  'refresh-work': '请以当前目标和逐项结果为准。旧记录仅供对照。',
  review: '请核对本版逐项结果，再决定是否接受。',
  'check-work': '请核对工作记录和实际使用结果。',
};

function historyResponse(data, w, request) {
  check(data?.project === w.project && data.work === w.work);
  const job = data.delivery;
  if (job === null) {
    check(!request);
    return null;
  }
  check(
    id(job?.request) &&
      (!request || job.request === request) &&
      positive(job.revision) &&
      positive(job.updatedAt) &&
      ['unconfirmed', 'blocked', 'ready-for-review', 'released'].includes(job.state) &&
      typeof job.sameRevision === 'boolean' &&
      [true, false, null].includes(job.sameRoot) &&
      typeof job.stillCurrent === 'boolean' &&
      Object.hasOwn(nextStep, job.next) &&
      Array.isArray(job.steps) &&
      job.steps.every(
        (s) =>
          id(s?.id) &&
          Object.hasOwn(kind, s.kind) &&
          Object.hasOwn(stepState, s.state) &&
          Number.isSafeInteger(s.round) &&
          s.round >= 0 &&
          (s.answer === null || Object.hasOwn(responseState, s.answer)) &&
          [true, false, null].includes(s.holdsResources) &&
          ['codex', 'claude', 'command', null].includes(s.host) &&
          typeof s.hasTurn === 'boolean',
      ),
  );
  return job;
}

function stepSummary(step) {
  const tool = { command: '本机命令', codex: 'Codex', claude: 'Claude' };
  return (
    '第 ' +
    (step.round + 1) +
    ' 轮 · ' +
    (step.kind === 'host' && step.host ? tool[step.host] : kind[step.kind]) +
    ' · ' +
    stepState[step.state]
  );
}

export function readHistory(box, ui, w, user, holdSuggestion) {
  const { active, button, api, showError, line, el, tag, sub, text, date } = ui;
  const marker = deliveryMarker(user, w.work);
  let request;
  async function load() {
    holdSuggestion(true);
    try {
      check(w.project === user.project);
      request ??= marker.get()?.request;
      const url =
        'recovery?work=' +
        encodeURIComponent(w.work) +
        (request ? '&request=' + encodeURIComponent(request) : '');
      const data = await api(url);
      if (!active()) return;
      const job = historyResponse(data, w, request);
      if (!job) {
        box.replaceChildren();
        holdSuggestion(false);
        return;
      }
      // Rereading an open record must not silently switch to a later attempt.
      request = job.request;
      const unresolved =
        job.state === 'unconfirmed' ||
        ['inspect-operation', 'inspect-execution'].includes(job.next);
      const stale = job.sameRoot === false || !job.sameRevision || job.revision !== w.rev;
      const label = unresolved
        ? '执行结果待核对'
        : stale
          ? '历史记录'
          : job.state === 'released'
            ? '已解除占用'
            : job.state === 'blocked'
              ? '交付已暂停'
              : job.stillCurrent
                ? '已完成交付步骤'
                : '历史记录';
      const last = job.steps.at(-1);
      const next = unresolved
        ? job.next === 'inspect-operation'
          ? job.next
          : 'inspect-execution'
        : stale || (!job.stillCurrent && job.next === 'review')
          ? 'refresh-work'
          : job.next;
      const trace = el(
        'details',
        el('summary', '查看交付步骤和查询命令'),
        sub('目标 r' + job.revision + ' · ' + date(job.updatedAt)),
        ...job.steps.map((step) => sub(stepSummary(step) + ' · ' + step.id)),
        sub('在原本机存储中运行。若曾指定 --state，请补上原存储目录。'),
        el('pre', recoveryCommand(w, job.request)),
      );
      box.dataset.deliveryState = unresolved ? 'unconfirmed' : job.state;
      box.replaceChildren(
        ...[
          line(el('h3', '上次本机交付'), tag(label, unresolved ? 'warn' : '')),
          last ? text(stepSummary(last)) : text('交付已登记，尚未查到执行步骤。'),
          last?.answer ? sub(responseState[last.answer]) : null,
          last?.holdsResources ? sub('工具仍保留资源，不能据此判断进程正在运行。') : null,
          job.sameRoot === false
            ? text('原工程与本次目录不符，请核对原位置。', 'warning')
            : job.sameRoot === null
              ? sub('本次未选择工程目录。')
              : null,
          text(nextStep[next], unresolved ? 'warning' : ''),
          (unresolved || job.state === 'blocked') &&
          job.steps.some((step) => step.host === 'codex' && step.hasTurn)
            ? sub(
                '原记录含 Codex 回合。如需查询，请在原工程用可信的 --delivery-profile 重开工作区，再单独确认查询。',
              )
            : null,
          sub('仅读取记录，未复查工程内容或启动工具。'),
          trace,
          button('重读交付记录', load, 'ghost'),
        ].filter(Boolean),
      );
      holdSuggestion(unresolved);
    } catch (e) {
      if (!active()) return;
      if (e.staleSession || [401, 403].includes(e.status)) return showError(e);
      box.dataset.deliveryState = 'unconfirmed';
      box.replaceChildren(
        text('暂未核对到原交付，请先确认原操作，勿重复发起。', 'warning'),
        el('pre', recoveryCommand(w, request)),
        button('重读交付记录', load),
      );
    }
  }
  void load();
}

export function activeRecords(data, person) {
  check(
    data?.project === person.project &&
      typeof data.more === 'boolean' &&
      Array.isArray(data.items) &&
      data.items.length <= 8 &&
      data.items.every(
        (item) =>
          id(item?.work?.work) &&
          item.work.project === person.project &&
          typeof item.work.goal?.title === 'string' &&
          id(item.request),
      ),
  );
  return data;
}

const turnState = {
  completed: '宿主已完成',
  failed: '宿主执行失败',
  interrupted: '宿主回合已中断',
  inProgress: '宿主报告仍在执行',
  unknown: '原回合状态未明',
};

// Only the configured server can offer an inspection for a recorded turn.
// Keep this observation separate from the receipt and the current acceptance.
export function turnPanel(ui, job, ticket, continuePlan) {
  const { el, sub, text, date, button, popup, api, active, showError, refreshStatus, hold } = ui;
  const action = job.actions.findLast((a) => a.kind === 'host');
  const op = job.observations.find((o) => o.id === ticket.action)?.execution;
  if (
    !action ||
    action.id !== ticket.action ||
    !op ||
    ticket.project !== job.project ||
    ticket.work !== job.work ||
    ticket.request !== job.request ||
    ticket.approval !== job.approval ||
    !hash(ticket.review) ||
    !id(ticket.action) ||
    !op.session ||
    !op.turn ||
    ticket.session !== op.session ||
    ticket.turn !== op.turn ||
    !ticket.executable ||
    !ticket.cwd ||
    ticket.cwd !== job.root ||
    !positive(ticket.timeoutMs) ||
    !positive(ticket.maxOutputBytes)
  )
    return text('原回合与交付记录不符，暂不能查询。', 'warning');
  const result = el('div');
  result.role = 'status';
  const valid = () => active() && result.isConnected;
  const start = button(
    '查询原 Codex 回合',
    () => {
      if (!valid()) return;
      popup(
        '核对本次查询',
        [
          text('将启动下列程序，读取指定会话的原回合。请确认程序、工作目录和回合均可信。'),
          el(
            'pre',
            [
              '程序　' + ticket.executable,
              '工作目录　' + ticket.cwd,
              '会话　' + ticket.session,
              '原回合　' + ticket.turn,
            ].join('\n'),
          ),
          sub(
            '查询最多 ' +
              ticket.timeoutMs / 1000 +
              ' 秒 · 输出上限 ' +
              ticket.maxOutputBytes +
              ' 字节',
          ),
          text(
            '程序将以你的系统账户运行。只查询这一次，不发送新回合，不解除占用，不确认验收。',
            'warning',
          ),
        ],
        '确认查询',
        async (form) => {
          if (!valid() || !form.isConnected) throw Error('交付已更新，请重新核对查询。');
          form.closest('dialog').close();
          // Each reviewed ticket is single use, including a lost response.
          start.remove();
          hold(true);
          result.replaceChildren(sub('正在查询原回合…'));
          try {
            const answer = await api('delivery/inspect', ticket);
            if (!valid()) return;
            check(
              ['project', 'work', 'request', 'action', 'session', 'turn'].every(
                (k) => answer?.[k] === ticket[k],
              ) &&
                positive(answer.observedAt) &&
                typeof answer.canContinue === 'boolean' &&
                typeof answer.latest === 'boolean' &&
                typeof answer.idle === 'boolean' &&
                Object.hasOwn(stepState, answer.recorded),
            );
            const observed =
              answer.queryState === 'completed' && Object.hasOwn(turnState, answer.hostState)
                ? answer.hostState
                : 'unknown';
            result.replaceChildren(
              text(turnState[observed], observed === 'unknown' ? 'warning' : ''),
              sub(
                date(answer.observedAt) +
                  ' · 本机执行记录为「' +
                  stepState[answer.recorded] +
                  '」。本次查询不改变交付或验收状态。',
              ),
            );
            const busy =
              observed === 'unknown' || observed === 'inProgress' || answer.idle === false;
            if (busy) {
              result.append(sub('尚未确认会话空闲。先核对原工具和文件，勿重复发起。'));
            } else {
              hold(false);
              if (answer.latest === false)
                result.append(sub('会话中有更新的回合，请回到原工具核对。'));
              else if (
                continuePlan &&
                answer.canContinue &&
                answer.continuationKind === continuePlan.kind &&
                answer.recorded === op.state &&
                answer.recorded === observed &&
                (observed === 'completed' ||
                  (continuePlan.kind === 'checks' && observed === 'failed'))
              ) {
                const label =
                  continuePlan.kind === 'feedback' ? '用原会话核对反馈' : '用原会话核对新计划';
                result.append(button(label, () => valid() && continuePlan.start(ticket)));
              } else result.append(sub('本次不能沿用原会话。请核对原回合、文件和当前目标。'));
            }
          } catch (e) {
            if (!valid()) return;
            if (e.staleSession || [401, 403].includes(e.status)) return showError(e);
            result.replaceChildren(
              text('未能确认原回合，请先核对原工具和回执。本次查询不会自动重试。', 'warning'),
            );
          } finally {
            if (valid()) result.append(button('重新核对查询条件', refreshStatus, 'ghost'));
          }
        },
        { focusHeading: true },
      );
    },
    'ghost',
  );
  return el('div', start, result);
}

export function checkContinuation(binding, ticket, w, followUp) {
  const host = binding?.preview?.plan?.host;
  if (ticket)
    check(
      id(binding?.request) &&
        binding.request !== ticket.request &&
        binding.approval !== ticket.approval &&
        hash(binding.approval) &&
        binding.preview?.digest === binding.approval &&
        ['project', 'work', 'seq', 'rev', 'window', 'candidate'].every(
          (key) => binding.preview?.work?.[key] === w[key],
        ) &&
        host?.host === 'codex' &&
        host.session === ticket.session &&
        host.priorTurn === ticket.turn,
    );
  if (ticket && followUp) {
    const reports = binding.preview.prompt?.followUp;
    check(
      Array.isArray(reports) &&
        reports.length === followUp.length &&
        followUp.every((record, index) => {
          const report = reports[index];
          return (
            report?.original?.candidate === w.candidate &&
            report.original.revision === w.rev &&
            report.issueId === record.issueId &&
            report.before === record.before &&
            report.after === record.after &&
            Array.isArray(report.steps) &&
            report.steps.length === record.steps.length &&
            record.steps.every((s, i) => s === report.steps[i])
          );
        }),
    );
  }
  return binding;
}
