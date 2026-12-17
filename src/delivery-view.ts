import { observationAssessmentRows } from './observation-assessment.js';
import type { DeliverySnapshot, EvidenceInput } from './schema.js';
import { sha256 } from './files.js';
import { terminalText } from './output.js';
import { requirementRows } from './review-overview.js';

const escape = (value: string) =>
  terminalText(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!,
  );

const script = `
const search = document.querySelector('#search');
const status = document.querySelector('#filter-status');
const cards = [...document.querySelectorAll('[data-obligation]')];
search.addEventListener('input', () => {
  const term = search.value.trim().toLocaleLowerCase();
  for (const card of cards) card.hidden = !card.textContent.toLocaleLowerCase().includes(term);
  status.textContent = cards.filter(card => !card.hidden).length + ' / ' + cards.length;
});
document.querySelector('#print').addEventListener('click', () => window.print());
const mapSearch = document.querySelector('#map-search');
const mapRows = [...document.querySelectorAll('[data-requirement]')];
mapSearch.addEventListener('input', () => {
  const term = mapSearch.value.trim().toLocaleLowerCase();
  for (const row of mapRows) row.hidden = !row.textContent.toLocaleLowerCase().includes(term);
  document.querySelector('#map-count').textContent = mapRows.filter(row => !row.hidden).length + ' / ' + mapRows.length;
});
`;

export const deliveryScriptHash = Buffer.from(sha256(script), 'hex').toString('base64');

const copy = {
  en: {
    page: 'Delivery review',
    snapshot: 'Local snapshot',
    generated: 'Generated',
    outcome: 'Requested outcome',
    selected: 'Selected claim',
    none: 'None',
    notAssessed: 'Not assessed',
    supported: 'Supported for this claim',
    failed: 'Failed',
    unresolved: 'Unresolved',
    evidenceState: 'Evidence applicability',
    current: 'Current at assessment',
    stale: 'Stale',
    unknown: 'Unknown',
    noReceipt:
      'Select a receipt to assess this claim. No checks were executed to create this page.',
    externalNote: 'This claim result does not decide overall delivery or release approval.',
    otherClaims: 'Other claims — not assessed on this page',
    obligations: 'Acceptance obligations',
    relationships: 'Conditions, scenarios and verification',
    relationshipsNote:
      'All declared conditions; only the selected claim and receipt are assessed. Mappings do not establish assertion coverage, real environment execution or overall completion. Observer assertions are not used to satisfy these conditions.',
    outsideSelection: 'Outside the selected claim — not assessed here',
    noScenario: 'No linked scenario declaration',
    mapSearch: 'Search condition, scenario or check',
    relatedClaims: 'Declared claims',
    search: 'Filter obligations',
    print: 'Print / save PDF',
    details: 'Agreement details',
    scope: 'Scope',
    invariants: 'Invariants',
    authority: 'Recorded authority',
    decisions: 'Decisions',
    nonGoals: 'Out of scope',
    references: 'Bound context references',
    next: 'Next actions to review',
    continuity: 'Continuity',
    changes: 'Changes requiring review',
    handoff: 'Saved handoff',
    noHandoff: 'No handoff recorded',
    blockers: 'Saved blockers',
    handoffNote: 'Saved notes must be rechecked against current facts and authority before acting.',
    checks: 'Recorded checks',
    execution: 'Execution',
    observation: 'Observation',
    artifacts: 'Artifact paths',
    observations: 'Saved observer assertions',
    feedback: 'Consumer feedback',
    feedbackTruncated: 'The feedback index is truncated; additional reports remain unexamined.',
    open: 'Open',
    investigating: 'Investigating',
    'awaiting-verification': 'Awaiting verification',
    resolved: 'Recorded resolved',
    dismissed: 'Recorded dismissed',
    feedbackNote:
      'Recorded workflow states only. History, current binding and references are not checked in this index. A recorded resolution is not acceptance; inspect feedback list before reuse.',
    expectedBehavior: 'Expected',
    actualBehavior: 'Observed',
    recordedState: 'Recorded state',
    target: 'Reported target / revision',
    targetEnvironment: 'Observed environment',
    targetData: 'Observed data identity',
    notRecorded: 'Not recorded',
    reportBasis: 'Reported task digest',
    observationNote:
      'Metadata only. Artifact integrity, local binding and remote state are not checked here; these assertions do not satisfy obligations.',
    truncated: 'The observation index is truncated. Additional records remain unexamined.',
    limitations: 'How to interpret this snapshot',
    receipt: 'Selected receipt',
    sources: 'Declared sources',
    allSources: 'All configured sources',
    empty: 'No records in this section',
    scenarios: 'Declared consumer scenarios',
    declaredTarget: 'Declared execution target',
    entry: 'Entry',
    preconditions: 'Preconditions and data',
    steps: 'Steps',
    expected: 'Expected behavior',
    recovery: 'Recovery / cleanup',
    scenarioNote:
      'These are declared procedures, not executed scenarios. Read the mapped obligation results and actual consumer observations; a surface label does not establish platform support.',
    satisfied: 'Satisfied',
    unsatisfied: 'Unsatisfied',
    'not-assessed': 'Not assessed',
    external: 'External observation required',
    reason: 'Assessment',
    linkedChecks: 'Required checks',
    'inputs-match': 'Declared inputs match the handoff',
    'reconcile-required': 'Review changes before resuming',
    'no-checkpoint': 'No saved handoff',
  },
  'zh-CN': {
    page: '交付审阅',
    snapshot: '本地记录快照',
    generated: '生成时间',
    outcome: '需求目标',
    selected: '本次评估的结论',
    none: '无',
    notAssessed: '尚未评估',
    supported: '证据支持本项结论',
    failed: '验证失败',
    unresolved: '尚未解决',
    evidenceState: '证据适用性',
    current: '评估时仍适用',
    stale: '已经过期',
    unknown: '无法确定',
    noReceipt: '选择一份验证记录后才能评估本项结论。生成此页面不会执行检查。',
    externalNote: '本项结论的结果不代表整体交付完成，也不授予发布权限。',
    otherClaims: '其他结论（本页未评估）',
    obligations: '验收要求',
    relationships: '条件、场景与验证关系',
    relationshipsNote:
      '列出全部声明条件，只评估所选声明和记录。关联关系不证明断言覆盖、真实环境执行或整体完成；不使用观察陈述满足这些条件。',
    outsideSelection: '不属于所选声明——本次未核对',
    noScenario: '未关联场景声明',
    mapSearch: '搜索条件、场景或检查',
    relatedClaims: '关联声明',
    search: '筛选验收要求',
    print: '打印 / 保存 PDF',
    details: '需求约定详情',
    scope: '范围',
    invariants: '必须保持的行为',
    authority: '记录的操作授权',
    decisions: '已记录的决策',
    nonGoals: '不包含的范围',
    references: '绑定的上下文引用',
    next: '下一步待审阅事项',
    continuity: '任务连续性',
    changes: '需要核对的变化',
    handoff: '已保存的交接',
    noHandoff: '尚无交接记录',
    blockers: '记录中的阻塞项',
    handoffNote: '采取行动前，需根据当前事实和已有授权核对交接文字。',
    checks: '检查记录',
    execution: '执行状态',
    observation: '观察结果',
    artifacts: '证据文件路径',
    observations: '保存的观察者陈述',
    feedback: '消费者反馈',
    feedbackTruncated: '反馈索引已截断，仍有未读取的报告。',
    open: '待处理',
    investigating: '调查中',
    'awaiting-verification': '待验证',
    resolved: '记录为已解决',
    dismissed: '记录为不采纳',
    feedbackNote:
      '此处仅展示记录的处理状态，未检查完整历史、当前绑定和引用证据。记录为已解决不等于验收通过；复用前请用 feedback list 检查。',
    expectedBehavior: '预期行为',
    actualBehavior: '实际行为',
    recordedState: '记录的状态',
    target: '报告的目标与版本',
    targetEnvironment: '观察环境',
    targetData: '观察数据身份',
    notRecorded: '未记录',
    reportBasis: '报告关联的任务摘要',
    observationNote:
      '此处仅读取元数据，未检查附件完整性、本地绑定或远端状态；这些陈述不会自动满足验收要求。',
    truncated: '观察记录索引已截断，仍有未读取的记录。',
    limitations: '如何理解本次快照',
    receipt: '选中的验证记录',
    sources: '声明的代码源',
    allSources: '配置中的全部代码源',
    empty: '本节暂无记录',
    scenarios: '声明的消费者场景',
    declaredTarget: '已声明的执行目标',
    entry: '入口',
    preconditions: '前置条件与数据',
    steps: '操作步骤',
    expected: '预期行为',
    recovery: '恢复与清理',
    scenarioNote:
      '以下是声明的操作规程，不表示场景已执行。需结合关联验收要求和真实消费者观察判断；端类型标签不代表已验证平台支持。',
    satisfied: '满足',
    unsatisfied: '不满足',
    'not-assessed': '尚未评估',
    external: '需要外部观察',
    reason: '评估说明',
    linkedChecks: '需要的检查',
    'inputs-match': '声明的输入与交接记录一致',
    'reconcile-required': '继续前需核对变化',
    'no-checkpoint': '尚无交接记录',
  },
};

export function renderDeliveryHtml(data: DeliverySnapshot, locale: 'en' | 'zh-CN'): string {
  const t = copy[locale];
  const verdict = data.receipt.verdict;
  const list = (items: string[]) =>
    items.length
      ? `<ul>${items.map((item) => `<li>${escape(item)}</li>`).join('')}</ul>`
      : `<p class="muted">${t.empty}</p>`;
  const section = (id: string, title: string, content: string) =>
    `<section id="${id}"><h2>${title}</h2>${content}</section>`;
  const badge = (state: string, label: string) =>
    `<span class="badge ${state}">${escape(label)}</span>`;
  const pair = (label: string, value: string) =>
    `<p><strong>${label}:</strong> ${escape(value)}</p>`;
  const observedTarget = (target: EvidenceInput['target']) =>
    pair(t.target, `${target.identity} / ${target.revision}`) +
    pair(t.targetEnvironment, target.environment ?? t.notRecorded) +
    pair(t.targetData, target.dataIdentity ?? t.notRecorded);
  const agreement = [
    pair(t.sources, data.task.sources?.join(', ') ?? t.allSources),
    `<h3>${t.scope}</h3>${list(data.task.scope)}`,
    `<h3>${t.invariants}</h3>${list(data.task.invariants)}`,
    `<h3>${t.authority}</h3>${list(data.task.authority)}`,
    `<h3>${t.decisions}</h3>${list(data.task.decisions.map((d) => `${d.question} → ${d.choice} (${d.basis})`))}`,
    `<h3>${t.nonGoals}</h3>${list(data.task.nonGoals)}`,
    `<h3>${t.references}</h3>${list(data.task.context.map((r) => `${r.source ? r.source + ':' : ''}${r.path} — ${r.why}`))}`,
  ].join('');
  const obligations = data.obligations
    .map(
      (o) =>
        `<article data-obligation><div class="row"><h3>${escape(o.id)}</h3>${badge(o.disposition, t[o.disposition])}</div>
    <p>${escape(o.description)}</p>
    ${pair(o.kind === 'external' ? t.external : t.linkedChecks, o.external ?? o.checks.join(', '))}
    ${pair(t.reason, o.reason)}</article>`,
    )
    .join('');
  const relationships = requirementRows(data)
    .map(
      (row) =>
        `<article data-requirement><h3>${escape(row.id)}</h3><p>${escape(row.description)}</p>
    ${badge(row.selected ? row.disposition : 'not-assessed', row.selected ? t[row.disposition] : t.outsideSelection)}
    ${pair(t.relatedClaims, row.claims.join(' · '))}
    ${pair(row.external === null ? t.linkedChecks : t.external, row.external ?? row.checks.join(' · '))}
    ${pair(t.scenarios, row.scenarios.map((scenario) => `${scenario.title} (${scenario.id} · ${scenario.surfaces.join(' / ')})`).join(' · ') || t.noScenario)}
    ${row.selected ? pair(t.reason, row.reason) : ''}</article>`,
    )
    .join('');
  const checks = (verdict?.checks ?? [])
    .map(
      (check) =>
        `<article><h3>${escape(check.id)}</h3>${pair(t.execution, check.execution)}
    ${pair(t.observation, check.observation)}<p>${escape(check.reason)}</p>
    <details><summary>${t.artifacts}</summary>${list(check.artifacts)}</details></article>`,
    )
    .join('');
  const scenarios = (data.task.scenarios ?? [])
    .map(
      (scenario) =>
        `<article><div class="row"><h3>${escape(scenario.title)}</h3><span class="muted">${escape(scenario.surfaces.join(' · '))}</span></div>
    ${pair(t.entry, scenario.entry)}${pair(t.declaredTarget, scenario.target ? `${scenario.target.identity} · ${scenario.target.revision} · ${scenario.target.environment} · ${scenario.target.dataIdentity}` : t.notAssessed)}<h3>${t.preconditions}</h3>${list(scenario.preconditions)}
    <h3>${t.steps}</h3><ol>${scenario.steps.map((step) => `<li>${escape(step)}</li>`).join('')}</ol>
    <h3>${t.expected}</h3>${list(scenario.expected)}${pair(t.recovery, scenario.recovery)}
    <h3>${t.obligations}</h3>${list(
      scenario.obligations.map((id) => {
        const obligation = data.obligations.find((item) => item.id === id);
        return `${id}: ${obligation ? t[obligation.disposition] : t.notAssessed}`;
      }),
    )}</article>`,
    )
    .join('');
  const observations = data.evidence.records
    .map(
      ({ id, observation: o }) =>
        `<article><h3>${escape(o.summary)}</h3>${o.operation ? pair(locale === 'zh-CN' ? '关联的本地检查请求（未核对远端）' : 'Linked local check request (remote state unchecked)', `${o.operation.id} · ${o.operation.requestDigest}`) : ''}${pair(t.observation, `${o.outcome} · ${o.observer} · ${o.observedAt}`)}
    ${observationAssessmentRows(o.assessment, locale)
      .map(([label, value]) => pair(label, value))
      .join(
        '',
      )}${observedTarget(o.target)}${pair(locale === 'zh-CN' ? '记录的场景' : 'Recorded scenario', o.scenario ?? (locale === 'zh-CN' ? '未指定' : 'Not specified'))}
    <p class="muted">${escape(id)} · ${escape(o.obligations.join(', '))}</p>${list(o.limitations)}</article>`,
    )
    .join('');
  const feedback = data.feedback.records
    .map((record) => {
      const report = record.report;
      return `<article><h3>${escape(report.title)}</h3>${pair(t.recordedState, `${t[record.recordedState]} (${record.recordedState}) · ${record.id} · #${record.sequence}`)}
      ${observedTarget(report.target)}${pair(t.reportBasis, report.observedTaskDigest ?? t.unknown)}
      ${pair(t.expectedBehavior, report.expected)}${pair(t.actualBehavior, report.actual)}
      <details><summary>${t.steps}</summary>${list(report.steps)}</details>
      ${record.latest.event.kind === 'update' ? `<p>${escape(record.latest.event.update.summary)}</p>${record.latest.event.update.next ? pair(t.next, record.latest.event.update.next) : ''}` : ''}</article>`;
    })
    .join('');
  return `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${deliveryScriptHash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer"><title>${escape(data.task.title)} · clinx</title>
<style>
:root{color-scheme:light;--ink:#142b35;--muted:#516873;--line:#d7e2e5;--accent:#00695c}
*{box-sizing:border-box}body{margin:0;background:#f3f6f5;color:var(--ink);font:16px/1.65 system-ui,-apple-system,sans-serif;overflow-wrap:anywhere}
a{color:var(--accent)}header,main,footer{max-width:1120px;margin:auto;padding:32px 28px}header{padding-top:48px}h1{font-size:clamp(27px,4vw,42px);line-height:1.2;margin:14px 0}h2{font-size:23px;margin:0 0 20px}h3{font-size:17px;margin:0 0 8px}p{margin:8px 0}ul,ol{padding-left:24px}.muted,small{color:var(--muted)}.eyebrow{font-weight:700;color:var(--accent);letter-spacing:.05em}
nav,.row,.toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:12px}nav{margin-top:24px;gap:20px}section{margin:0 0 26px;padding:26px;background:#fff;border:1px solid var(--line);border-radius:14px}article{margin-top:16px;padding:20px;border:1px solid var(--line);border-radius:10px}article[hidden]{display:none}.row{justify-content:space-between}.cards{display:grid;grid-template-columns:1fr 1fr;gap:20px}.cards section{height:100%}.badge{display:inline-block;padding:4px 10px;border-radius:7px;background:#edf1f3;font-weight:650}.supported,.satisfied{background:#dceee8;color:#12503e}.failed,.unsatisfied{background:#fae2df;color:#822d24}.unresolved,.stale{background:#fff0cf;color:#745000}.summary{border-left:5px solid var(--accent)}.toolbar{margin-bottom:20px}input,button{font:inherit;border:1px solid #8ba4ad;border-radius:7px;padding:8px 12px;max-width:100%;background:white;color:var(--ink)}input{flex:1;min-width:160px}button{cursor:pointer}a:focus-visible,button:focus-visible,input:focus-visible,summary:focus-visible{outline:3px solid #007d70;outline-offset:3px}details{margin-top:14px}summary{cursor:pointer;font-weight:650}.note{padding:12px 16px;background:#f0f5f5;border-radius:8px}footer{padding-top:0}
@media(max-width:650px){header,main,footer{padding:22px 16px}.cards{grid-template-columns:1fr}.cards section{height:auto}section{padding:20px 16px}article{padding:16px 12px}nav{gap:12px}h1{font-size:29px}.toolbar input{flex-basis:100%}}
@media print{body{background:white;font-size:11pt}header,main,footer{max-width:none;padding:12px}.toolbar,nav,button{display:none}article[hidden]{display:block}section{break-inside:auto}article{break-inside:avoid}.cards{display:block}.cards section{height:auto}details::details-content{display:block}.badge{border:1px solid #aaa}a{color:inherit;text-decoration:none}}
</style></head><body>
<header><div class="row"><span class="eyebrow">CLINX / ${t.page}</span><button id="print">${t.print}</button></div>
<h1>${escape(data.task.title)}</h1><p class="muted">${t.snapshot} · ${escape(data.task.id)} · ${t.generated} ${escape(data.generatedAt)}</p>
<nav aria-label="${t.page}"><a href="#outcome">${t.outcome}</a><a href="#obligations">${t.obligations}</a><a href="#next">${t.next}</a><a href="#observations">${t.observations}</a></nav></header>
<main>
${data.feedback.records.length || data.feedback.issues.length || data.feedback.truncated ? `<p class="note"><a href="#feedback">${t.feedback}</a> · ${data.feedback.records.length} · ${t.feedbackNote}</p>` : ''}
${section('outcome', t.outcome, `<p>${escape(data.task.outcome)}</p><details><summary>${t.details}</summary>${agreement}</details>`)}
<div class="cards">
${section(
  'claim',
  t.selected,
  `<h3>${escape(data.claim ?? t.none)}</h3>${badge(verdict?.decision ?? 'not-assessed', verdict ? t[verdict.decision] : t.notAssessed)}
${pair(t.evidenceState, verdict ? t[verdict.applicability] : t.notAssessed)}
${verdict ? list(verdict.reasons) : `<p>${t.noReceipt}</p>`}
${data.receipt.issue ? `<p class="note">${escape(data.receipt.issue)}</p>` : ''}
${data.receipt.path ? pair(t.receipt, data.receipt.path) : ''}<p class="muted">${t.externalNote}</p>
${data.otherClaims.length ? pair(t.otherClaims, data.otherClaims.join(', ')) : ''}`,
)}
${section(
  'continuity',
  t.continuity,
  `<h3>${escape(t[data.continuity as keyof typeof t] ?? data.continuity)}</h3>
${data.changes.length ? `<h3>${t.changes}</h3>${list(data.changes)}` : ''}
<p class="muted">${t.handoffNote}</p>`,
)}
</div>
${section('relationships', t.relationships, `<p class="note">${t.relationshipsNote}</p><details><summary>${t.relationships}</summary><div class="toolbar"><label for="map-search">${t.mapSearch}</label><input id="map-search" type="search" autocomplete="off"><output id="map-count" aria-live="polite">${data.task.obligations?.length ?? 0} / ${data.task.obligations?.length ?? 0}</output></div>${relationships || `<p>${t.empty}</p>`}</details>`)}
${section('obligations', t.obligations, `<div class="toolbar"><label for="search">${t.search}</label><input id="search" type="search" autocomplete="off"><output id="filter-status" aria-live="polite">${data.obligations.length} / ${data.obligations.length}</output></div>${obligations || `<p>${t.empty}</p>`}`)}
${scenarios ? section('scenarios', t.scenarios, `<p class="note">${t.scenarioNote}</p>${scenarios}`) : ''}
${section('next', t.next, `<ol>${data.next.map((item) => `<li>${escape(item.description)}</li>`).join('')}</ol>`)}
${section('feedback', t.feedback, `<p class="note">${t.feedbackNote}</p>${feedback || `<p>${t.empty}</p>`}${data.feedback.issues.length ? list(data.feedback.issues.map((issue) => `${issue.path}: ${issue.error}`)) : ''}${data.feedback.truncated ? `<p>${t.feedbackTruncated}</p>` : ''}`)}
${section('checks', t.checks, checks || `<p>${t.empty}</p>`)}
${section(
  'handoff',
  t.handoff,
  data.checkpoint
    ? `<p class="muted">${escape(data.checkpoint.createdAt)} · ${escape(data.checkpoint.note.state)} · ${escape(data.checkpoint.note.focus)}</p>
     <p>${escape(data.checkpoint.note.summary)}</p><h3>${t.blockers}</h3>${list(data.checkpoint.note.blockers)}<p class="muted">${t.handoffNote}</p>`
    : `<p>${t.noHandoff}</p>`,
)}
${section(
  'observations',
  t.observations,
  `<p class="note">${t.observationNote}</p>${observations || `<p>${t.empty}</p>`}
${data.evidence.issues.length ? list(data.evidence.issues.map((item) => `${item.path}: ${item.error}`)) : ''}
${data.evidence.truncated ? `<p class="note">${t.truncated}</p>` : ''}`,
)}
${section('limits', t.limitations, list(data.limits))}
</main><footer class="muted">clinx · ${t.snapshot} · ${escape(data.generatedAt)}</footer><script>${script}</script></body></html>`;
}
