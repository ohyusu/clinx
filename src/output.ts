import { patchStates, type PatchReport } from './patch-command.js';
import { scopeSummary } from './context/decision.js';
import { ZodError } from 'zod';
import { digest, Fault } from './identity.js';
import { guidance } from './status.js';
import { FeedbackHistory, type ArtifactInfo, type Goal } from './schema.js';
import type { Trial } from './context/rehearsal.js';
import type { Assessment } from './inspect.js';
import type { Result } from './verify.js';

export function errorDetails(error: unknown, remote = false) {
  if (error instanceof Fault)
    return { status: error.status, code: error.code, message: error.message };
  if (error instanceof ZodError)
    return {
      status: 400,
      code: 'INVALID',
      message: error.issues
        .slice(0, 6)
        .map((i) => i.path.join('.') + ' ' + i.message)
        .join(' / '),
    };
  if (error instanceof SyntaxError)
    return { status: 400, code: 'INVALID', message: 'Invalid JSON document' };
  return {
    status: 500,
    code: 'ERROR',
    message: remote
      ? 'Unable to complete the request'
      : error instanceof Error
        ? error.message
        : 'Unknown error',
  };
}
const safe = (s: string) =>
  s.replace(
    /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029\u200b\ufeff]/gu,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'),
  );
function format(value: unknown, depth = 0): string {
  const pad = '  '.repeat(depth);
  if (typeof value !== 'object' || value === null) return safe(String(value ?? '—'));
  if (Array.isArray(value) && value.length === 0) return '[]';
  return Object.entries(value)
    .map(
      ([k, v]) =>
        pad +
        (Array.isArray(value) ? '• ' : safe(k) + '  ') +
        (v && typeof v === 'object' ? '\n' : '') +
        format(v, depth + 1),
    )
    .join('\n');
}
type Cell = Result['cells'][number];
type Issue = Result['issues'][number];
type Group = Result['work']['goal']['combinations'][number];

// Escape every data-bearing line after composition. Only the formatter adds newlines.
const lines = (items: string[]) => items.map(safe).join('\n');

export function projectsText(
  items: ReturnType<typeof import('./projects.js').projectList>['items'],
  custom = false,
) {
  if (!items.length) return 'No remembered projects. Use clinx project bind ID --root DIR.';
  return lines(
    items.flatMap((item) => [
      item.project + '  ·  ' + new Date(item.at).toISOString(),
      ...item.roots.map((root) => '  ' + (root.path ?? root.name) + '  ·  ' + root.id),
      '  Version  ' + item.version,
      '  ' + item.open + (custom ? ' --state DIR  (use the same directory)' : ''),
    ]),
  );
}

export function attentionText(
  page: Awaited<ReturnType<import('./task.js').Workspace['attention']>>,
  project: string,
) {
  const reasons = {
    pending: 'check original operation',
    rule: 'decide rule',
    incoming: 'review incoming feedback',
    reported: 'follow up reported issue',
    assigned: 'assigned for review',
  };
  return lines([
    'Project  ' + project + '  ·  My work',
    ...page.items.map(
      ({ work, reasons: why }) =>
        work.work + '  ·  ' + work.goal.title + '  ·  ' + why.map((k) => reasons[k]).join(', '),
    ),
    ...(page.items.length
      ? ['Open with clinx show ID --project ' + project]
      : [page.next ? 'No pending items on this page.' : 'No further items in this view.']),
    ...(page.next
      ? ['Continue with clinx attention --project ' + project + ' --after ' + page.next]
      : []),
  ]);
}
export function assessmentText(a: Assessment, trial: Trial) {
  const project = { empty: '空目录', existing: '已读取工程', unread: '工程内容待核对' };
  return lines([
    '静态分析  ·  ' + project[a.projectState] + '  ·  未运行工程命令',
    a.goal,
    scopeSummary(a.intent.scope),
    ...a.intent.protect.map((s) => (a.intent.restrictions.includes(s) ? '限制  ' : '原话  ') + s),
    ...a.intent.questions.map((q) => '待核对  ' + q),
    '',
    '建议  ' + a.next,
    '比较规则  clinx rehearse ' + trial.topic,
    '在 clinx draft 中选择。省略则保持待定，暂不能自动交付或接受。仅在问题不适用时用 --rule skip。',
    ...trial.paths[0]!.options.map((o) => '  ' + o.label + '  ·  --rule ' + o.id),
    '',
    '建议核对的例子',
    ...a.cases.map((c) => '  ' + c.when + ' → ' + c.expect),
    '',
    ...a.sources.map((s) => s.name + '  ·  ' + s.id + '  ·  读取 ' + s.files + ' 个文件'),
    ...a.suggestions
      .slice(0, 3)
      .map((s) => `  ${s.source}/${s.path}:${s.line}  ·  ${s.reason}  ·  ${s.digest}`),
    ...a.gaps.map((s) => '提示  ' + s),
    '用 --json 查看完整试算、所选材料和工程检查建议。',
  ]);
}

export function trialText(trial: Trial, selected: string) {
  const path = trial.paths.find((item) => item.id === selected)!;
  return lines([
    '规则试算 · ' + trial.question,
    '以下均为假设结果，未执行项目、采纳规则或验证实际行为。',
    trial.premise,
    '',
    path.label + '  [' + path.id + ']',
    path.setup,
    ...path.options.map((o) => o.label + '  [' + o.id + ']  ' + o.tradeoff),
    ...path.options[0]!.steps.flatMap((step, i) => [
      '',
      i + 1 + '. ' + step.action,
      ...path.options.map((o) => {
        const current = o.steps[i]!;
        return '  ' + o.label + '  ·  ' + current.result + current.consequence;
      }),
    ]),
    '',
    ...trial.paths
      .filter((p) => p !== path)
      .map((p) => p.label + '  ·  clinx rehearse ' + trial.topic + ' --path ' + p.id),
    '确认后可在 clinx draft 中加 --rule ID --path ' +
      path.id +
      '。预设规则包含所有路径的检查。也可用 --choice FILE 自定规则和反例。',
    '暂不决定可省略选项。仅当问题与本次需求无关时用 --rule skip，不附加 --path。',
  ]);
}

function ruleLines(goal: Goal) {
  if (goal.pendingRule)
    return [
      '待决定  ' + goal.pendingRule.question,
      '待定期间不能自动交付或接受成果。仅在问题不适用时用 clinx draft 的 --rule skip。',
      '先比较规则  clinx rehearse ' + goal.pendingRule.topic,
    ];
  const choice = goal.decision;
  return choice
    ? [
        '已选规则  ' +
          choice.label +
          '  ·  ' +
          choice.topic +
          '/' +
          choice.path +
          '  ·  ' +
          choice.option,
        choice.question,
      ]
    : [];
}

export function draftText(goal: Goal) {
  return lines([
    '目标草稿  ·  尚未创建工作或授权执行',
    goal.detail,
    '目标阶段  ' +
      goal.finish +
      '  ·  执行者 ' +
      goal.executor +
      '  ·  审阅者 ' +
      (goal.reviewer ?? '待认领'),
    ...(goal.pendingRule || goal.decision
      ? ruleLines(goal)
      : ['本次试算问题不适用，未采用任何规则。']),
    ...goal.restrictions.map((value) => '限制  ' + value),
    '',
    ...goal.checks.flatMap((check) => [
      check.id +
        '  ·  ' +
        { required: '必达', protect: '保护', explore: '探索建议' }[check.category] +
        '  ·  ' +
        (check.method === 'review' ? '人工复查' : '自动检查'),
      '  ' + check.when + ' → ' + check.expect,
    ]),
    '用 --json 核对完整草稿，再决定是否使用 clinx start。',
  ]);
}

function time(ms: number) {
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : 'time unavailable';
}
function conditions(id: string, group?: Group) {
  return (
    'Combination  ' +
    id +
    (group
      ? '  ·  environment ' +
        group.environment +
        '  ·  consumer ' +
        group.consumer +
        '  ·  data ' +
        group.data
      : '  ·  conditions unavailable')
  );
}
function criterion(check: Cell['criterion']) {
  const category = { required: 'required', protect: 'protection', explore: 'exploratory' }[
    check.category
  ];
  return [
    category +
      '  ·  ' +
      (check.method === 'review' ? 'manual review' : check.method) +
      '  ·  ' +
      check.subject,
    '    When  ' + check.when,
    '    Expect  ' + check.expect,
  ];
}
function observation(f: Cell['facts'][number]) {
  const build = f.method === 'review' && !f.loaded.length ? '  ·  loaded build unverified' : '';
  return [
    '    Actual  ' + f.outcome + '  ·  ' + f.actual,
    '      #' +
      f.event +
      '  ·  ' +
      f.producer +
      '  ·  ' +
      f.route +
      '  ·  ' +
      time(f.observedAt) +
      build +
      (f.method === 'review'
        ? '  ·  operator (self-reported): ' + (f.operator ?? 'unspecified')
        : ''),
  ];
}
function inspectionLines(c: Cell) {
  if (!c.inspection) return [];
  const { trace, components, focus, event, direct } = c.inspection;
  const names = [
    trace.missing.length ? 'missing ' + trace.missing.join(', ') : '',
    trace.changed.length ? 'changed ' + trace.changed.join(', ') : '',
    trace.extra ? 'extra names ' + trace.extra : '',
  ].filter(Boolean);
  const mismatch = trace.responseIssue;
  const builds = components.filter((b) => b.state !== 'matched');
  return [
    '    Browser #' +
      event +
      '  ·  ' +
      {
        components: 'Check component identity first',
        request: 'Check the request triggered by the reviewed action',
        response: 'Check the browser response',
        render: 'Check the rendered result',
        selection: 'Check retention of the selected filter',
        outcome: 'Check the result of opening the selected item',
        uncertain: 'Inspect the observation before drawing a conclusion',
        matched: 'Declared checks matched',
      }[focus],
    '      ' +
      [
        trace.selection !== 'unchecked' ? 'last selection ' + trace.selection : '',
        'request ' + trace.request,
        ...names,
        trace.status !== null ? 'HTTP ' + trace.status : '',
        'JSON ' + trace.response,
        'visible DOM ' + trace.render,
        trace.outcome ? 'opened result ' + trace.outcome : '',
      ]
        .filter(Boolean)
        .join('  ·  '),
    ...(mismatch && mismatch !== 'invalid-json'
      ? [
          '      First JSON difference  #' +
            mismatch.index +
            (mismatch.field ? ' ' + mismatch.field : '') +
            (mismatch.length
              ? ' array ' + mismatch.length + ' than expected'
              : mismatch.expected === mismatch.received
                ? ' value mismatch'
                : ' expected ' + mismatch.expected + ', received ' + mismatch.received),
        ]
      : []),
    '      ' +
      (builds.length
        ? 'Components  ' + builds.map((b) => b.id + ' ' + b.state).join(', ')
        : 'Loaded components matched') +
      (direct ? '  ·  Direct HTTP for planned query  ' + direct.check + ' ' + direct.outcome : ''),
  ];
}
function checkLines(c: Cell) {
  const [kind, ...steps] = criterion(c.criterion);
  const title =
    '  ' +
    c.state.toUpperCase() +
    '  ' +
    c.combination +
    '/' +
    c.check +
    '  ·  ' +
    kind +
    (c.opinion ? '' : '  ·  no decision');
  const out = [title, ...steps, ...inspectionLines(c)];
  if (!c.facts.length) out.push('    Actual  no applicable observation');
  // Show each outcome, even when an early failure was followed by many passes.
  const latest = new Map(c.facts.map((f, i) => [f.outcome, i]));
  if (latest.size < c.facts.length)
    out.push(
      '    Last recorded per outcome  ·  ' +
        c.facts.length +
        ' applicable observations  ·  use --json for all',
    );
  for (const i of [...latest.values()].sort((a, b) => a - b)) out.push(...observation(c.facts[i]!));
  if (c.excluded.length)
    out.push(
      '    Excluded  ' +
        c.excluded.length +
        '  ·  ' +
        [...new Set(c.excluded.map((x) => x.reason))].join(', '),
    );
  if (c.opinion) out.push('    Review  ' + c.opinion.stance + '  ·  ' + c.opinion.reason);
  return out;
}
function report(q: Issue | FeedbackHistory['issue']) {
  const steps = q.reproduction;
  return [
    '  Feedback  ' + q.description + '  [' + q.id + ' · ' + q.combination + '/' + q.check + ']',
    '    Reported on  ' + q.candidate + '  ·  r' + q.rev + '  ·  ' + q.reporter,
    ...(steps
      ? [
          ...(steps.scene
            ? [
                '    Offline HTML  ' +
                  steps.scene.component +
                  ' · event ' +
                  steps.scene.event +
                  ' · ' +
                  steps.scene.width +
                  ' × ' +
                  steps.scene.height +
                  ' · reported actions, not a verification',
              ]
            : []),
          '    Before  ' + steps.before,
          ...steps.steps.map((s, i) => '      ' + (i + 1) + '. ' + s),
          '    After  ' + steps.after,
        ]
      : []),
  ];
}
function feedback(r: Result, q: Issue) {
  if (q.resolved) {
    const { kind, by, reason } = q.resolved;
    return [
      '  Feedback  ' + q.description + '  [' + q.id + ' · ' + kind + ' by ' + by + ']',
      '    Reason  ' + reason,
      ...(kind === 'verified'
        ? ['    Retest history  clinx show ' + r.work.work + ' --feedback ' + q.id]
        : []),
    ];
  }
  const out = report(q);
  const t = q.retest;
  const cell = r.cells.find((c) => c.combination === q.combination && c.check === q.check);
  const fact = t.factIndex === undefined ? undefined : cell?.facts[t.factIndex];
  if (
    (t.factIndex !== undefined || t.state === 'ready') &&
    (!fact ||
      fact.event !== t.event ||
      fact.observedAt !== t.observedAt ||
      fact.candidate !== t.candidate ||
      fact.candidate !== r.work.candidate ||
      fact.rev !== r.work.rev ||
      fact.window !== r.work.window ||
      fact.event <= q.opened ||
      fact.observedAt <= q.openedAt ||
      fact.check !== q.check ||
      fact.combination !== q.combination ||
      (t.state === 'ready' &&
        (!r.complete ||
          r.work.pending ||
          cell?.state !== 'pass' ||
          fact.outcome !== 'pass' ||
          t.finding !== digest(fact))))
  ) {
    out.push('    Retest  observation unavailable. Read the current result again.');
    return out;
  }
  // Use the event reference alone if the exact observation is already visible above.
  const repeated =
    fact && cell?.facts.slice(t.factIndex! + 1).some((f) => f.outcome === fact.outcome);
  out.push(
    '    Retest  ' +
      t.state +
      (fact ? '  ·  #' + fact.event + (repeated ? '  ·  ' + fact.actual : '') : ''),
  );
  if (t.state === 'ready' && t.finding)
    out.push('    Confirmation  ' + JSON.stringify({ event: t.event, finding: t.finding }));
  return out;
}
function summary(r: Result & { artifacts?: ArtifactInfo[] }) {
  const w = r.work;
  const g = w.goal;
  const out = [
    g.title + '  ·  ' + w.project + '/' + w.work + '  r' + w.rev + '  ·  target ' + g.finish,
    (r.action === 'accepted' ? '' : r.accepted ? 'Accepted  ·  ' : 'Not accepted  ·  ') +
      guidance[r.action],
    'Required checks  ' +
      r.passing +
      '/' +
      r.required +
      '  ·  ' +
      (r.complete ? 'full result set' : 'partial result set') +
      '  ·  ' +
      (r.independent ? 'independent review required' : 'personal review'),
    'Requested by  ' +
      w.createdBy +
      '  ·  executor ' +
      g.executor +
      '  ·  reviewer ' +
      (w.assigned ?? 'unassigned'),
    ...ruleLines(g),
  ];
  if (r.scope?.outcome && r.scope.outcome !== 'delivery') {
    const a = r.answer;
    const message = [
      g.title + '  ·  ' + w.project + '/' + w.work + '  r' + w.rev,
      scopeSummary(r.scope),
      guidance[r.action],
    ];
    if (a && w.reply)
      message.push(
        '答复 #' + w.reply.event + '  ·  ' + w.reply.by + '  ·  ' + time(w.reply.at),
        '执行者陈述，未经独立验收。',
        ...(a.kind === 'patch' && a.explanation
          ? [
              '原因  ' + a.explanation.summary,
              '依据  ' + a.explanation.evidence,
              '反证  ' + a.explanation.counterevidence,
              '未知  ' + a.explanation.unknowns,
              '复查  ' + a.explanation.recheck,
              '补丁说明  ' + a.summary,
            ]
          : [a.summary]),
        ...(a.kind === 'explanation'
          ? [
              '依据  ' + a.evidence,
              '反证  ' + a.counterevidence,
              '未知  ' + a.unknowns,
              '复查  ' + a.recheck,
            ]
          : [
              '基准  ' + a.baseline,
              a.bases ? '原文件指纹 · ' + a.bases.length + ' 份，尚未与本机核对' : '未附原文件指纹',
              '选定本机原文件核对 · clinx patch help',
              '保护  ' + a.protected,
              '未验证  ' + a.unverified,
              '补丁文本 · 未应用',
              ...a.diff
                .replace(/\r?\n$/u, '')
                .split(/\r?\n/u)
                .map((line) => '  │ ' + line),
            ]),
      );
    if (r.issues.length)
      message.push('仍需核对反馈记录  ' + r.issues.filter((i) => !i.resolved).length);
    return lines(message);
  }
  for (const file of r.artifacts ?? []) {
    out.push(
      'File #' +
        file.seq +
        '  ' +
        file.component +
        '  ·  ' +
        file.format +
        '  ·  ' +
        file.size +
        ' bytes  ·  ' +
        file.status +
        '  ·  ' +
        (file.recipient ? 'publisher and ' + file.recipient : 'all work readers') +
        '  ·  expires ' +
        time(file.expiresAt),
      '  SHA-256  ' + file.artifact,
    );
    if (file.status === 'available')
      out.push(
        '  For authorized recipients  clinx artifact save ' +
          w.work +
          ' --project ' +
          w.project +
          ' --event ' +
          file.seq +
          ' --file NEWFILE',
      );
    if (file.format === 'html' && file.status === 'available' && !w.pending) {
      const prefix =
        'clinx artifact revisit ' +
        w.work +
        ' --project ' +
        w.project +
        ' --event ' +
        file.seq +
        ' --candidate ' +
        file.candidate;
      const open = r.issues.filter(
        (q) => !q.resolved && q.reproduction?.scene?.component === file.component,
      );
      const first =
        r.cells.find(
          (c) => c.criterion.subject === 'web' || c.criterion.subject === 'experience',
        ) ?? r.cells[0];
      if (open.length)
        for (const q of open) out.push('  Revisit trusted HTML  ' + prefix + ' --issue ' + q.id);
      else if (first)
        out.push(
          '  Try trusted HTML  ' +
            prefix +
            ' --combination ' +
            first.combination +
            ' --check ' +
            first.check,
        );
    }
  }
  if (w.pending)
    out.push(
      'Pending operation  ' +
        w.pending.id +
        '  ·  ' +
        w.pending.actor +
        '  ·  ' +
        time(w.pending.at),
    );
  if (g.detail !== g.title) out.push('Goal  ' + g.detail);
  for (const restriction of g.restrictions) out.push('Limit  ' + restriction);
  if (w.candidate && r.content) {
    const item = r.content;
    out.push(
      'Delivery  ' +
        item.label +
        '  ·  by ' +
        (w.author ?? 'unknown') +
        '  ·  ' +
        w.candidate.slice(0, 12),
    );
    if (item.summary !== item.label) out.push('  ' + item.summary);
    if (w.previewUpdate) {
      const { url, by, event } = w.previewUpdate;
      out.push(
        '  Preview ' +
          (url ? url + '  ·  verify the running version' : 'withdrawn') +
          '  ·  updated by ' +
          by +
          ' at #' +
          event,
      );
    } else if (item.preview)
      out.push('  Declared preview  ' + item.preview + '  ·  verify the running version');
  } else
    out.push(
      w.candidate ? 'Delivery  candidate details unavailable' : 'Delivery  none for this revision',
    );
  let group: string | undefined;
  for (const c of r.cells) {
    if (c.combination !== group) {
      group = c.combination;
      out.push(
        '',
        conditions(
          group,
          g.combinations.find((v) => v.id === group),
        ),
      );
    }
    out.push(...checkLines(c));
  }
  if (r.issues.length) {
    out.push('');
    for (const q of r.issues.filter((q) => !q.resolved)) out.push(...feedback(r, q));
    for (const q of r.issues.filter((q) => q.resolved)) out.push(...feedback(r, q));
  }
  out.push(
    '',
    'Request binding  ' +
      JSON.stringify({
        expected: w.seq,
        rev: w.rev,
        candidate: w.candidate,
        window: w.window,
        evidence: r.evidence,
      }),
  );
  return lines(out);
}
function history(r: FeedbackHistory) {
  const { closure, issue, group, observation: f } = r;
  const [kind, ...steps] = criterion(r.criterion);
  return lines([
    'Historical retest  ·  ' + r.project + '/' + r.work + '  ·  read only',
    'This records the closure at that time. Current validity and acceptance are separate.',
    ...report(issue),
    '',
    conditions(group.id, group),
    '  ' + group.id + '/' + r.criterion.id + '  ·  ' + kind,
    ...steps,
    '    Retested on  ' + f.candidate + '  ·  r' + f.rev + '  ·  window ' + f.window,
    ...observation(f),
    '    Closed by  ' + closure.actor + '  ·  #' + closure.seq + '  ·  ' + time(closure.at),
    '    Reason  ' + issue.resolved!.reason,
    '    Finding  ' + closure.retest!.finding,
  ]);
}
export function render(data: unknown, json: boolean) {
  if (json) return JSON.stringify(data);
  if (
    data &&
    typeof data === 'object' &&
    'note' in data &&
    'items' in data &&
    'event' in data &&
    'digest' in data &&
    'state' in data &&
    'source' in data
  ) {
    const report = data as PatchReport;
    return lines([
      ...report.note.split('\n'),
      ...report.items.map(
        (file, i) =>
          '  ' +
          (i + 1) +
          ' · ' +
          file.path +
          ' · ' +
          patchStates[file.state] +
          (file.line ? ' · 第 ' + file.line + ' 行' : ''),
      ),
    ]);
  }
  if (
    data &&
    typeof data === 'object' &&
    'keyDigest' in data &&
    'recovered' in data &&
    'normal' in data &&
    'message' in data &&
    typeof data.message === 'string'
  )
    return data.message.split('\n').map(safe).join('\n');
  if (typeof data === 'string') return data.split('\n').map(safe).join('\n');
  if (
    data &&
    typeof data === 'object' &&
    'receipt' in data &&
    'result' in data &&
    'applicable' in data &&
    'items' in data
  ) {
    const { receipt, applicable, result } = data as Awaited<
      ReturnType<typeof import('./probe.js').runProbe>
    >;
    return (
      lines([
        'Probe #' +
          receipt.seq +
          '  ·  ' +
          receipt.requestId +
          '  ·  ' +
          (applicable
            ? 'All requested checks passed and still apply'
            : 'Pass not established for this run'),
        'Current work result',
      ]) +
      '\n' +
      summary(result)
    );
  }
  if (
    data &&
    typeof data === 'object' &&
    'cells' in data &&
    'work' in data &&
    'evidence' in data &&
    'action' in data
  )
    return summary(data as Result);
  if (
    data &&
    typeof data === 'object' &&
    'issue' in data &&
    'observation' in data &&
    'criterion' in data &&
    'group' in data &&
    'closure' in data &&
    'project' in data &&
    'work' in data
  )
    return history(FeedbackHistory.parse(data));
  return format(data);
}
