import { ZodError } from 'zod';
import type { init } from './install.js';
import type { inspect } from './inspect.js';
import type { status } from './status.js';
import type { delivery } from './delivery.js';
import type { FeedbackHandoff, TaskHandoff, HostSessionPage } from './schema.js';
import type { listFeedback } from './feedback.js';
import type { prepareHostContinuation, inspectHostContinuation } from './host-continuation.js';
import type { MetricReport } from './schema.js';

export class CliError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly hint: string,
  ) {
    super(message);
  }
}

// Repository names and descriptions are data, not terminal control sequences.
export const terminalText = (value: string): string =>
  value.replace(
    /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
const responsibilityLines = (roles?: {
  owner?: string | undefined;
  reviewer?: string | undefined;
  recipient?: string | undefined;
}) =>
  (['owner', 'reviewer', 'recipient'] as const)
    .filter((key) => roles?.[key])
    .map((key) => `  recorded ${key}: ${terminalText(roles![key]!)}`);
const label = (key: string) =>
  key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
function lines(value: unknown, depth = 0): string[] {
  const indent = '  '.repeat(depth);
  if (Array.isArray(value))
    return value.length
      ? value.flatMap((item) => {
          const rendered = lines(item, depth + 1);
          return [`${indent}- ${rendered[0]!.trimStart()}`, ...rendered.slice(1)];
        })
      : [`${indent}(none)`];
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    if (!entries.length) return [`${indent}(empty object)`];
    return entries.flatMap(([key, item]) => {
      const heading = `${indent}${terminalText(label(key))}:`;
      if (item !== null && typeof item === 'object') return [heading, ...lines(item, depth + 1)];
      return [`${heading} ${terminalText(String(item))}`];
    });
  }
  return [`${indent}${terminalText(String(value))}`];
}

export function renderResult(
  command: string,
  root: string,
  result: unknown,
  locale: 'en' | 'zh-CN' = 'en',
): string {
  if (command === 'resource catalog-migrate') {
    const data = result as
      | Awaited<ReturnType<typeof import('./product-catalog.js').previewLocalCatalogMigration>>
      | Awaited<ReturnType<typeof import('./product-catalog.js').applyLocalCatalogMigration>>;
    const cn = locale === 'zh-CN';
    return [
      cn ? '本机项目与资源目录事务存储' : 'LOCAL PROJECT AND RESOURCE CATALOG STORAGE',
      ...lines(data),
      data.applied
        ? cn
          ? 'SQLite 是当前目录权威；不要使用旧客户端或恢复旧 JSON 索引。'
          : 'SQLite is selected. Do not use older clients or restore the old JSON index as authority.'
        : cn
          ? '仅预览；停止其他 Clinx 进程、备份后使用核对过的摘要明确应用。'
          : 'Preview only. Stop other clinx processes, back up the catalog and apply the reviewed digest explicitly.',
      '',
    ].join('\n');
  }
  if (command === 'resource search') {
    const data = result as Awaited<
      ReturnType<typeof import('./product-resource-adapters.js').readMaterialResourceCatalog>
    >;
    return [
      'RESOURCE SEARCH — read-only',
      'Source: ' + terminalText(data.teamName ?? 'Local workspace'),
      ...data.resources.flatMap((resource) => [
        terminalText(resource.name) + ' [' + resource.type + '] · v' + resource.revision,
        '  ' + resource.id + ' · ' + resource.digest,
        '  ' + terminalText(resource.description.slice(0, 300)),
      ]),
      'Next cursor: ' + terminalText(data.next ?? '(end of this query)'),
      'Read the selected version with resource show. Discovery does not authorize use.',
      '',
    ].join('\n');
  }
  if (
    command === 'resource show' ||
    command === 'resource capture' ||
    command === 'resource snapshot' ||
    command === 'resource import-git' ||
    command === 'resource request'
  ) {
    // Native JSON callers may deliberately read the exact saved auxiliary bytes.
    // A human-readable terminal view never emits their opaque Base64 payloads.
    const visible = JSON.parse(JSON.stringify(result), (key, value) =>
      key === 'skillFiles' && Array.isArray(value)
        ? value.map((file: { path: string; dataBase64: string }) => ({
            path: file.path,
            sizeBytes: Buffer.from(file.dataBase64, 'base64').length,
          }))
        : key === 'attachment' && value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).filter(([field]) => field !== 'dataBase64'))
          : value,
    );
    return (
      (command === 'resource show'
        ? 'RESOURCE — selected version'
        : command === 'resource import-git'
          ? 'GIT SKILL — reviewed local source'
          : command === 'resource request'
            ? 'CATALOG REQUEST — original receipt'
            : 'RESOURCE SNAPSHOT — saved locally') +
      '\n' +
      lines(visible).join('\n') +
      '\nNo Skill execution or task acceptance.\n'
    );
  }
  if (command === 'task sessions') {
    const data = result as HostSessionPage;
    return [
      'NATIVE SESSION METADATA',
      `Directory: ${terminalText(data.directory)}`,
      ...data.sessions.map(
        (x) =>
          `${terminalText(x.id)} [${terminalText(x.status)}] ${terminalText(x.title)}${x.selectable ? '' : ' (not selectable)'}`,
      ),
      `Next cursor: ${terminalText(data.nextCursor ?? '(end of this query)')}`,
      data.note,
      '',
    ].join('\n');
  }
  if (command === 'task continue' && result && typeof result === 'object' && 'argv' in result) {
    const data = result as Awaited<ReturnType<typeof prepareHostContinuation>>;
    return [
      'NATIVE CONTINUATION PREVIEW',
      `Host: ${data.input.host}; session: ${data.input.session}`,
      `Workspace: ${terminalText(data.cwd)}`,
      `Operation: ${data.input.id}`,
      'Run in your interactive terminal:',
      terminalText(data.shell ?? JSON.stringify(data.argv)),
      'Inspect after running or interruption:',
      terminalText(data.inspectShell ?? JSON.stringify(data.inspectArgv)),
      data.instruction,
      data.note,
      '',
    ].join('\n');
  }
  if (command === 'task continue' || command === 'task host-operation') {
    const data = result as Awaited<ReturnType<typeof inspectHostContinuation>> & {
      alreadyRecorded?: boolean;
    };
    return [
      'NATIVE CONTINUATION RECORD',
      `Task: ${terminalText(data.request.taskId)}; operation: ${data.request.input.id}`,
      `Host: ${data.request.input.host}; session: ${data.request.input.session}`,
      `Recorded process state: ${data.state}; exit code: ${data.result?.exitCode ?? 'unknown'}; signal: ${terminalText(data.result?.signal ?? 'none recorded')}`,
      ...(data.alreadyRecorded ? ['Existing operation returned; no host was started again.'] : []),
      ...(data.result?.error ? [terminalText(data.result.error)] : []),
      ...(data.continuationIssue ? [terminalText(data.continuationIssue)] : []),
      data.note,
      '',
    ].join('\n');
  }
  if (command === 'task handoff') return (result as TaskHandoff).markdown;
  if (command === 'feedback handoff') return (result as FeedbackHandoff).markdown;
  if (command === 'feedback list') {
    const data = result as Awaited<ReturnType<typeof listFeedback>>;
    if ('records' in data)
      return [
        'FEEDBACK INDEX — recorded states; history and references not checked',
        `Task: ${terminalText(data.taskId)}`,
        ...data.records.map(
          (record) =>
            `  ${terminalText(record.id)} #${record.sequence} [recorded ${record.recordedState}]: ${terminalText(record.report.title)}`,
        ),
        ...data.issues.map(
          (issue) => `  issue: ${terminalText(issue.path)} — ${terminalText(issue.error)}`,
        ),
        ...(data.truncated ? ['Index truncated; inspect a known feedback ID with --record.'] : []),
        terminalText(data.instruction),
        '',
      ].join('\n');
    return [
      `FEEDBACK — ${terminalText(data.id)} on task ${terminalText(data.taskId)}`,
      terminalText(data.report.title),
      `Recorded state: ${data.recordedState}; sequence: ${data.latest.sequence}`,
      `History: ${data.integrity}; local binding: ${data.localBinding}; report basis: ${data.reportBasis}`,
      `Local review required: ${data.reviewRequired}`,
      `Target: ${terminalText(data.report.target.identity)} / ${terminalText(data.report.target.revision)}`,
      `Observed environment: ${terminalText(data.report.target.environment ?? 'Not recorded')}`,
      `Observed data identity: ${terminalText(data.report.target.dataIdentity ?? 'Not recorded')}`,
      `Expected: ${terminalText(data.report.expected)}`,
      `Actual: ${terminalText(data.report.actual)}`,
      'Reproduction:',
      ...data.report.steps.map((step) => `  ${terminalText(step)}`),
      'History:',
      ...data.events.map((event) =>
        event.event.kind === 'report'
          ? `  #${event.sequence}: report by ${terminalText(event.event.report.reporter)}`
          : `  #${event.sequence}: recorded ${event.event.update.state} by ${terminalText(event.event.update.actor)} — ${terminalText(event.event.update.summary)}`,
      ),
      ...(data.latest.event.kind === 'update' && data.latest.event.update.next
        ? [`Saved next: ${terminalText(data.latest.event.update.next)}`]
        : []),
      'Latest reference inspection:',
      ...data.references.map((reference) => `  ${terminalText(reference.reason)}`),
      ...data.issues.map((issue) => `  issue: ${terminalText(issue)}`),
      terminalText(data.note),
      '',
    ].join('\n');
  }
  if (command === 'feedback add' || command === 'feedback update') {
    const data = result as {
      taskId: string;
      id: string;
      sequence: number;
      alreadyRecorded: boolean;
      path: string;
      note: string;
    };
    return [
      `FEEDBACK ${data.alreadyRecorded ? 'ALREADY RECORDED' : 'RECORDED'}`,
      `Task: ${terminalText(data.taskId)}; report: ${terminalText(data.id)}; current sequence: ${data.sequence}`,
      `Event: ${terminalText(data.path)}`,
      `Continue the original task: clinx context ${terminalText(data.taskId)}`,
      terminalText(data.note),
      '',
    ].join('\n');
  }
  if (command === 'delivery') {
    const { delivery: data, exported } = result as Awaited<ReturnType<typeof delivery>>;
    const verdict = data.receipt.verdict;
    return [
      'DELIVERY REVIEW — local snapshot; no checks executed',
      `Task: ${terminalText(data.task.id)} — ${terminalText(data.task.title)}`,
      `Outcome: ${terminalText(data.task.outcome)}`,
      `Generated: ${data.generatedAt}`,
      `Selected claim: ${terminalText(data.claim ?? '(no verification plan)')}`,
      `Receipt: ${terminalText(data.receipt.path ?? '(not selected)')}`,
      `Assessment: ${verdict ? `${verdict.decision}; applicability: ${verdict.applicability}` : 'not assessed'}`,
      ...(data.receipt.issue ? [`Receipt issue: ${terminalText(data.receipt.issue)}`] : []),
      ...data.otherClaims.map((claim) => `Other claim (not assessed): ${terminalText(claim)}`),
      `Continuity: ${data.continuity}`,
      ...data.changes.map((change) => `  change: ${terminalText(change)}`),
      '',
      'Acceptance obligations:',
      ...data.obligations.map(
        (item) =>
          `  ${item.disposition}: ${terminalText(item.id)} — ${terminalText(item.description)}\n    ${terminalText(item.reason)}`,
      ),
      ...(data.task.scenarios?.length
        ? [
            '',
            'Declared consumer scenarios — procedures, not execution results:',
            ...data.task.scenarios.map(
              (scenario) =>
                `  ${terminalText(scenario.id)} [${scenario.surfaces.join(', ')}]: ${terminalText(scenario.title)}\n    Entry: ${terminalText(scenario.entry)}\n    Obligations: ${scenario.obligations.map(terminalText).join(', ') || '(none declared)'}`,
            ),
          ]
        : []),
      '',
      'Next actions to review:',
      ...data.next.map((item) => `  [${item.kind}] ${terminalText(item.description)}`),
      ...(data.checkpoint
        ? [
            '',
            `Saved handoff: ${data.checkpoint.note.state} — ${terminalText(data.checkpoint.note.summary)}`,
            ...responsibilityLines(data.checkpoint.note.responsibility),
            ...data.checkpoint.note.blockers.map(
              (blocker) => `  saved blocker (recheck): ${terminalText(blocker)}`,
            ),
          ]
        : []),
      '',
      'Saved observer assertions — integrity and binding not checked:',
      ...data.evidence.records.map(
        (record) =>
          `  observer ${record.observation.outcome}: ${terminalText(record.observation.summary)}; scenario: ${terminalText(record.observation.scenario ?? 'not specified')}`,
      ),
      ...data.evidence.issues.map((issue) => `  issue: ${terminalText(issue.error)}`),
      ...(data.evidence.truncated
        ? ['  Index truncated; additional observations remain unexamined.']
        : []),
      '',
      'Feedback — recorded states; inspect history and current evidence before reuse:',
      ...data.feedback.records.map(
        (record) =>
          `  ${terminalText(record.id)} #${record.sequence} [recorded ${record.recordedState}]: ${terminalText(record.report.title)}`,
      ),
      ...data.feedback.issues.map((issue) => `  feedback issue: ${terminalText(issue.error)}`),
      ...(data.feedback.truncated
        ? ['  Feedback index truncated; additional reports remain unexamined.']
        : []),
      ...(exported ? [`Offline HTML: ${terminalText(exported)}`] : []),
      'Exit zero means this view was returned. A selected claim does not decide complete delivery or release approval.',
      'Use --json for details; use reconcile for verdict exit codes.',
      '',
    ].join('\n');
  }
  if (command === 'status') {
    const data = result as Awaited<ReturnType<typeof status>>;
    const skills = data.skills;
    const managed = skills && 'managed' in skills && skills.managed;
    return [
      'LOCAL STATUS — no checks executed; acceptance not assessed',
      `Workspace: ${terminalText(data.root)}`,
      `CLI: ${terminalText(data.version)}`,
      `Skills: ${!skills ? 'could not inspect' : managed ? 'local installation recorded' : 'no local ownership record (host/team Skills may still be available)'}`,
      ...(skills && 'matchesPackage' in skills
        ? [
            `Bundled Skill bytes match: ${skills.matchesPackage}`,
            ...skills.warnings.map((warning) => `Warning: ${terminalText(warning)}`),
            ...(skills.files ?? [])
              .filter((file) => file.local !== 'unchanged' || !file.matchesPackage)
              .map(
                (file) =>
                  `  ${file.local}: ${terminalText(file.path)}${file.owned ? '' : ' (user-owned)'}; package match: ${file.matchesPackage}`,
              ),
            ...(!skills.matchesPackage
              ? ['Review clinx skill status before updating; preserve local customizations.']
              : []),
          ]
        : []),
      'Host Skill discovery: not observed by this CLI',
      `Configuration: ${data.configuration.state} (not required for Skill use)`,
      `${data.requestedTask ? 'Requested task records' : 'Saved tasks on this page'}: ${data.tasks.length}`,
      ...(data.nextAfter
        ? [
            `More tasks: repeat status with --after ${terminalText(data.nextAfter)} (or use task list).`,
          ]
        : []),
      ...data.tasks.flatMap((task) => [
        `  ${terminalText(task.id)} — ${terminalText(task.title ?? '(no readable CLI contract)')}`,
        ...(task.checkpoint
          ? [
              `    saved handoff: ${task.checkpoint.state}; focus: ${task.checkpoint.focus}`,
              ...responsibilityLines(task.checkpoint.responsibility),
            ]
          : []),
        ...task.issues.map((issue) => `    issue: ${terminalText(issue.error)}`),
        ...(task.recovery
          ? [
              `    Recovery needed: ${task.recovery.state}; historical metadata only, no authority restored`,
              ...task.recovery.records.map(
                (record) => `      ${record.kind}: ${terminalText(record.path)}`,
              ),
              ...task.recovery.issues.map(
                (issue) =>
                  `      issue: ${terminalText(issue.path)} — ${terminalText(issue.error)}`,
              ),
              ...(task.recovery.truncated ? ['      Additional history remains unexamined.'] : []),
            ]
          : []),
      ]),
      ...(data.selected
        ? [
            `Selected task: ${terminalText(data.selected.task.id)}; continuity: ${data.selected.continuity}`,
            ...data.selected.changes.map((change) => `  change: ${terminalText(change)}`),
            `Saved observations: ${data.selected.evidence.records.length} listed; ${data.selected.evidence.issues.length} issue(s); artifacts and applicability not checked`,
            ...data.selected.evidence.records.map(
              (entry) =>
                `  observer ${entry.observation.outcome} [${terminalText(entry.id)}]: ${terminalText(entry.observation.summary)}; scenario: ${terminalText(entry.observation.scenario ?? 'not specified')}`,
            ),
            ...data.selected.evidence.issues.map(
              (issue) =>
                `  evidence issue: ${terminalText(issue.path)} — ${terminalText(issue.error)}`,
            ),
            ...(data.selected.evidence.truncated
              ? ['  Evidence discovery truncated; omitted observations remain unexamined.']
              : []),
            `Inspect saved observations: clinx evidence list ${terminalText(data.selected.task.id)} --record UUID`,
            `Feedback: ${data.selected.feedback.records.length} listed; history and references not checked`,
            ...data.selected.feedback.records.map(
              (record) =>
                `  recorded ${record.recordedState} [${terminalText(record.id)}]: ${terminalText(record.report.title)}`,
            ),
            ...data.selected.feedback.issues.map(
              (issue) => `  feedback issue: ${terminalText(issue.error)}`,
            ),
            ...(data.selected.feedback.truncated
              ? ['  Feedback discovery truncated; omitted reports remain unexamined.']
              : []),
            ...(data.selected.checkpoint
              ? [
                  `Saved summary: ${terminalText(data.selected.checkpoint.note.summary)}`,
                  ...responsibilityLines(data.selected.checkpoint.note.responsibility),
                  ...data.selected.checkpoint.note.blockers.map(
                    (blocker) => `  saved blocker (recheck): ${terminalText(blocker)}`,
                  ),
                  `Saved next action (recheck before acting): ${terminalText(data.selected.checkpoint.note.next)}`,
                ]
              : []),
          ]
        : []),
      ...data.issues.map(
        (issue) =>
          `Issue (${terminalText(issue.component)}): ${terminalText(issue.message)}\n${(issue.fields ?? []).map((field) => `  ${terminalText(field.path)}: ${terminalText(field.message)}\n`).join('')}  ${terminalText(issue.hint)}`,
      ),
      '',
      terminalText(data.next),
      'Use --json for details. This snapshot does not certify source access, approvals or delivery.',
      '',
    ].join('\n');
  }
  if (['init', 'skill update', 'skill remove'].includes(command)) {
    const data = result as Awaited<ReturnType<typeof init>>;
    const conflicts = data.files.filter((file) => file.status === 'conflict').length;
    return [
      `${data.applied ? 'APPLIED' : 'PREVIEW — no files written'}: ${command}`,
      `Workspace: ${terminalText(data.root)}`,
      `CLI package: ${terminalText(data.origin.version)} | Recorded Skill version: ${terminalText(data.installedVersion ?? 'none')}`,
      `Package root: ${terminalText(data.packageRoot)}`,
      ...data.warnings.map((warning) => `Warning: ${terminalText(warning)}`),
      '',
      `Files: ${Object.entries(
        data.files.reduce<Record<string, number>>((counts, file) => {
          counts[file.status] = (counts[file.status] ?? 0) + 1;
          return counts;
        }, {}),
      )
        .map(([state, count]) => `${count} ${state}`)
        .join(', ')}`,
      `Skill folders: ${data.agent === 'codex' ? '.agents/skills/' : 'clinx/skills/'}clinx-delivery and clinx-knowledge; entry: clinx/agent-entry.md`,
      ...data.files
        .filter((file) => ['conflict', 'update', 'remove', 'missing'].includes(file.status))
        .map(
          (file) =>
            `  ${file.status.padEnd(10)} ${terminalText(file.path)}${file.owned ? '' : ' (user-owned)'}`,
        ),
      '',
      `Ownership record: ${data.installationRecord}`,
      'Use --json for the complete per-file plan and ownership.',
      ...(data.backup ? [`Original files retained: ${terminalText(data.backup)}`] : []),
      ...(conflicts ? [`${conflicts} conflict(s) must be resolved before writing.`] : []),
      ...(!data.applied
        ? [`To apply this operation, add --apply to the same command and target.`]
        : []),
      terminalText(data.next),
      '',
    ].join('\n');
  }
  if (command === 'metrics') {
    const data = result as MetricReport;
    const t = (en: string, cn: string) => (locale === 'zh-CN' ? cn : en);
    const time = (value: number | null) =>
      value === null ? t('not observed', '未观测') : `${value}ms`;
    const measured = (value: string) =>
      value === 'observed' ? t('observed', '已有记录') : t('not observed', '未观测');
    const phaseLines = (['understand', 'operate', 'recover', 'review'] as const).flatMap(
      (phase) => {
        const item = data.events.phases[phase];
        const names = { understand: '理解', operate: '操作', recover: '恢复', review: '审阅' };
        return [
          `  ${t(phase, names[phase])}: ${measured(item.measurement)}; ${t('events', '事件')} ${item.events}; ${t('recorded duration sum', '记录时长之和')} ${time(item.recordedDurationSumMs)} (${item.durationObservations} ${t('timed events', '条有时长事件')})`,
          `    ${t('outcomes: started / completed / failed / cancelled / unknown', '记录结果：开始 / 完成 / 失败 / 取消 / 未知')}: ${item.started} / ${item.completed} / ${item.failed} / ${item.cancelled} / ${item.unknown}`,
        ];
      },
    );
    const native = data.nativeGoals;
    const outcomes = data.outcomes;
    return [
      t(
        'LOCAL ACTIVITY OBSERVATIONS — historical facts; no productivity or acceptance claim',
        '本地活动记录 — 历史事实，不代表提效或验收结论',
      ),
      `${t('Scope digest', '范围摘要')}: ${terminalText(data.scopeDigest ?? t('(workspace events)', '（工作区事件）'))}`,
      `${t('Event window', '事件时间范围')}: ${terminalText(data.window.from ?? t('(no events)', '（无事件）'))} → ${terminalText(data.window.to ?? t('(no events)', '（无事件）'))}`,
      `${t('Usage events', '使用事件')}: ${measured(data.events.measurement)}; ${data.events.total} ${t('records', '条记录')}; ${t('issues', '异常')} ${data.events.issues}; ${t('truncated', '已截断')} ${data.events.truncated}`,
      t('Interaction observations (no automatic collection):', '交互记录（当前没有自动采集）：'),
      ...phaseLines,
      `${t('Private activity ledger', '私有活动账本')}: ${t(data.activity.state, { enabled: '已启用', disabled: '未启用', unavailable: '不可用' }[data.activity.state])}; ${t('selected archives / retained facts / issues', '选定档案 / 保留事实 / 异常')} ${data.activity.selectedArchives ?? t('unknown', '未知')} / ${data.activity.retainedFacts ?? t('unknown', '未知')} / ${data.activity.issues}`,
      t(
        'Selected local archives only; adoption, native read classifications and reported effects are separate, not causal evidence.',
        '仅包含明确选定的本地档案；采纳、原生读取分类和报告效果分别记录，不代表因果贡献。',
      ),
      ...(outcomes
        ? [
            '',
            t(
              'Recorded delivery outcomes (historical local metadata):',
              '交付结果记录（本地历史元数据）：',
            ),
            `  ${t('receipts: runs / checks / pass / fail / inconclusive', '执行记录：运行 / 检查 / 通过 / 失败 / 不确定')}: ${outcomes.receipts.runs} / ${outcomes.receipts.checks} / ${outcomes.receipts.pass} / ${outcomes.receipts.fail} / ${outcomes.receipts.inconclusive}; ${t('recorded busy time (interval union)', '记录中的运行时长（区间合并）')} ${time(outcomes.receipts.recordedBusyMs)}; ${t('issues / truncated', '异常 / 截断')} ${outcomes.receipts.issues} / ${outcomes.receipts.truncated}`,
            `  ${t('evidence: records / reported pass / fail / inconclusive', '观察记录：总数 / 声明通过 / 失败 / 不确定')}: ${outcomes.evidence.records} / ${outcomes.evidence.pass} / ${outcomes.evidence.fail} / ${outcomes.evidence.inconclusive}; ${t('issues / truncated', '异常 / 截断')} ${outcomes.evidence.issues} / ${outcomes.evidence.truncated}`,
            `  ${t('feedback: reports / open / investigating / awaiting verification / resolved / dismissed', '问题记录：总数 / 待处理 / 调查中 / 待验证 / 已记录解决 / 已忽略')}: ${outcomes.feedback.reports} / ${outcomes.feedback.open} / ${outcomes.feedback.investigating} / ${outcomes.feedback.awaitingVerification} / ${outcomes.feedback.resolved} / ${outcomes.feedback.dismissed}; ${t('issues / truncated', '异常 / 截断')} ${outcomes.feedback.issues} / ${outcomes.feedback.truncated}`,
          ]
        : [
            '',
            t(
              'Select a task ID to include recorded delivery metadata.',
              '选择任务 ID 可查看交付结果的历史元数据。',
            ),
          ]),
      ...(native
        ? [
            '',
            t(
              'Native Goal usage (retained historical observations):',
              '原生 Goal 用量（历史观测记录）：',
            ),
            `  ${t('observed goals / registered deliveries / unobserved deliveries', '已观测 Goal / 已登记交付 / 未观测交付')}: ${native.observedGoals} / ${native.deliveries} / ${native.unobservedDeliveries}`,
            `  ${t('recorded tokens', '记录 Token 数')}: ${native.recordedTokens ?? t('not observed', '未观测')}; ${t('recorded native time sum', '宿主记录时长之和')}: ${native.recordedTimeSeconds === null ? t('not observed', '未观测') : native.recordedTimeSeconds + 's'}; ${t('issues / truncated', '异常 / 截断')}: ${native.issues} / ${native.truncated}`,
            t(
              '  Historical cumulative counters, not billed usage, elapsed delivery time or cost.',
              '  历史累计计数，不等于计费 Token、交付耗时或成本。',
            ),
          ]
        : []),
      '',
      ...(locale === 'zh-CN'
        ? [
            '  范围：没有自动采集交互；缺失时长是未知，不是零成本。',
            '  时长：事件时长之和可能重叠；运行时长合并并行区间，均不等于人工投入、交付耗时或节省时间。',
            '  数据：执行记录仅限当前任务摘要匹配的有限索引；观察和问题记录包含历史版本。异常和截断会使总数不完整。',
            '  结论：未复核适用性和附件完整性，不代表验收、远端事实或真实提效。提效需要预先定义的受控对照试点。',
            '  隐私：不输出任务原文、路径或用户/会话身份，不上传。摘要和时间戳仍应在共享前检查。',
          ]
        : data.limitations.map((item) => `  limitation: ${terminalText(item)}`)),
      '',
    ].join('\n');
  }
  if (command === 'inspect') {
    const data = result as Awaited<ReturnType<typeof inspect>>;
    return [
      `INSPECTION — ${data.candidates.length} unreviewed command candidate(s); nothing executed`,
      `Workspace: ${terminalText(root)}`,
      `Configuration: ${data.configured ? 'present' : 'not configured (not required for inspection)'}`,
      '',
      ...(data.coordination
        ? [
            `Coordination workspace (navigation only, not a source): ${terminalText(data.coordination.root)}`,
            ...data.coordination.index.map((file) => `  reference: ${terminalText(file.path)}`),
            ...data.coordination.skillDirectories.map(
              (path) => `  possible Skill directory (not activation): ${terminalText(path)}`,
            ),
            ...data.coordination.diagnostics.map(
              (issue) =>
                `  diagnostic: ${terminalText(issue.path)} — ${terminalText(issue.reason)}`,
            ),
          ]
        : []),
      ...data.sources.flatMap((source) => [
        `${source.origin === 'discovered' ? 'Discovered repository candidate (not connected)' : 'Source'} ${terminalText(source.id)}: ${terminalText(source.root)}`,
        ...source.index.map((file) => `  reference: ${terminalText(file.path)}`),
        ...source.skillDirectories.map(
          (path) => `  possible Skill directory (not activation): ${terminalText(path)}`,
        ),
        ...source.diagnostics.map(
          (issue) => `  diagnostic: ${terminalText(issue.path)} — ${terminalText(issue.reason)}`,
        ),
      ]),
      '',
      ...data.candidates.flatMap((candidate) => [
        `  ${terminalText(candidate.source)} / ${candidate.purpose}: argv ${terminalText(JSON.stringify(candidate.command))}`,
        `    cwd: ${terminalText(candidate.cwd)}; origin: ${terminalText(candidate.origin.path)} (${terminalText(candidate.origin.key)})`,
      ]),
      ...data.discoveryIssues.map(
        (issue) => `  discovery gap: ${terminalText(issue.path)} — ${terminalText(issue.reason)}`,
      ),
      ...(data.locations.length
        ? [
            'Other directories (no project manifest inspected; select only those relevant to the request):',
            ...data.locations.map((item) => `  ${terminalText(item.path)}`),
          ]
        : []),
      ...(data.locationsTruncated
        ? ['Discovery limits reached; this is not a complete inventory.']
        : []),
      ...(!data.candidates.length
        ? [
            'No command candidates at the selected root(s). Follow the applicable project guidance or native Skill/tool catalog; this does not mean no tools or tests exist.',
          ]
        : []),
      '',
      'Candidates are not verified, authorized or ready to run. Read definitions, hooks and targets first.',
      'Use --json for hashes, per-candidate review notes and full inspection limits.',
      '',
    ].join('\n');
  }
  let title = `clinx ${command}`;
  if (command === 'verify' || command === 'reconcile') {
    const data = result as { verdict?: { decision: string; applicability: string } };
    title = data.verdict
      ? `${data.verdict.decision.toUpperCase()} — applicability: ${data.verdict.applicability}`
      : 'PREVIEW — no checks executed; no claim established';
  }
  const location =
    command === 'resources' || command.startsWith('example ') ? 'Invoked from' : 'Workspace';
  return `${title}\n${location}: ${terminalText(root)}\n\n${lines(result).join('\n')}\n`;
}

export function errorResult(error: unknown, command: string) {
  if (error instanceof CliError)
    return { error: error.message, code: error.code, hint: error.hint };
  if (error instanceof ZodError)
    return {
      error: 'Invalid structured input',
      code: 'INVALID_INPUT',
      issues: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      hint: 'Read the relevant schema (clinx resources). Correct the declared input; do not invent project facts to satisfy it.',
    };
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return {
    error: error instanceof Error ? error.message : String(error),
    code:
      typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS')
        ? 'USAGE'
        : error instanceof SyntaxError
          ? 'INVALID_JSON'
          : 'OPERATION_FAILED',
    hint:
      code === 'ENOENT'
        ? 'Check the selected --root and path. Imports (--file) are relative to invoking cwd; receipts are relative to --root.'
        : `Run clinx ${command ? `${command} ` : ''}--help. Inspect any recorded effects before retrying a write.`,
  };
}

export function renderError(error: ReturnType<typeof errorResult>): string {
  return `Error [${error.code}]: ${terminalText(error.error)}\n${'issues' in error ? lines(error.issues).join('\n') + '\n' : ''}Next: ${terminalText(error.hint)}\n`;
}
