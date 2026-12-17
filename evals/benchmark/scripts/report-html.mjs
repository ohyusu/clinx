const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character],
  );

/** Present the shared aggregate without recomputing scores or running a candidate. */
export function renderBenchmarkReport(report, locale = 'en') {
  if (!['en', 'zh-CN'].includes(locale)) throw new Error('Unsupported report locale');
  if (report?.version !== 2 || !Array.isArray(report.summary) || !Array.isArray(report.records))
    throw new Error('Expected a version 2 benchmark aggregate');
  const t = (en, zh) => (locale === 'zh-CN' ? zh : en);
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const unknown = `<span class="unknown">${t('Unknown', '未知')}</span>`;
  const rate = (value) => (value === null ? unknown : escape(percent.format(value)));
  const count = (value) => escape(number.format(value));
  const measured = (value, samples, unit = '') =>
    `${value === null ? unknown : escape(number.format(value) + unit)}<small>${t('Known samples: ', '已知样本：')}${count(samples)}</small>`;
  const arms = {
    baseline: t('Baseline', '基线'),
    skill: t('Skill', '仅 Skill'),
    'skill-cli': t('Skill + optional CLI', 'Skill + 可选 CLI'),
  };
  const scenarios = {
    'campaign-cross-repo': t('Cross-repository delivery', '跨仓库交付'),
    'campaign-resume-drift': t('Resume after drift', '漂移后恢复'),
    'campaign-confirmation': t('Design confirmation boundary', '方案确认边界'),
  };
  const table = (headers, rows) =>
    `<div class="table-scroll"><table><thead><tr>${headers.map((header) => `<th scope="col">${header}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const cell = (value, className = '') =>
    `<td${className ? ` class="${className}"` : ''}>${value}</td>`;
  const scenarioSections = [...new Set(report.summary.map((row) => row.scenario))]
    .map((scenario) => {
      const rows = report.summary.filter((row) => row.scenario === scenario);
      const acceptance = table(
        [
          t('Treatment', '处理组'),
          t('Planned', '计划'),
          t('Recorded', '已记录'),
          t('Passed', '通过'),
          t('Failed', '失败'),
          t('Unknown', '未知'),
          t('Confirmed passes / all planned', '确认通过 / 全部计划'),
          t('Pass rate when all verdicts exist', '全部结论已知时的通过率'),
        ],
        rows.map(
          (row) =>
            `<tr><th scope="row">${escape(arms[row.arm] ?? row.arm)}</th>` +
            cell(count(row.planned)) +
            cell(count(row.recorded)) +
            cell(count(row.passed), 'pass') +
            cell(count(row.failed), 'fail') +
            cell(count(row.unknown), 'unknown') +
            cell(
              `${rate(row.confirmedPassRate)}<small>${count(row.passed)} / ${count(row.planned)}</small>`,
            ) +
            cell(rate(row.passRate)) +
            '</tr>',
        ),
      );
      const measurements = table(
        [
          t('Treatment', '处理组'),
          t('Mean recorded phase time', '已记录阶段的平均耗时'),
          t('Mean confirmed check fraction', '平均确认通过检查比例'),
          t('CLI use', 'CLI 使用比例'),
          t('Failed operational outcomes', '运行失败数'),
          t('Unknown operational outcomes', '运行结果未知数'),
          t('Operational failure rate', '运行失败率'),
        ],
        rows.map(
          (row) =>
            `<tr><th scope="row">${escape(arms[row.arm] ?? row.arm)}</th>` +
            cell(measured(row.meanElapsedMs, row.elapsedSamples, ' ms')) +
            cell(
              `${rate(row.meanChecksPassed)}<small>${t('Known samples: ', '已知样本：')}${count(row.checkSamples)}</small>`,
            ) +
            cell(row.arm === 'skill-cli' ? rate(row.cliUseRate) : t('Not applicable', '不适用')) +
            cell(count(row.operationalFailures)) +
            cell(count(row.operationalUnknown), 'unknown') +
            cell(rate(row.operationalFailureRate)) +
            '</tr>',
        ),
      );
      return `<section class="card scenario"><h2>${escape(scenarios[scenario] ?? scenario)}</h2><p class="code muted">${escape(scenario)}</p>${acceptance}<details><summary>${t('Recorded time, checks and operational outcomes', '已记录耗时、检查与运行结果')}</summary>${measurements}<p class="muted">${t('Means use their displayed known sample counts. A two-phase run needs both times; missing time is unknown, while an observed zero is valid. The confirmed check fraction uses the declared check count. CLI use is only observed for the optional-CLI arm. Operational failure and acceptance failure are separate observations.', '均值仅使用所列已知样本。双阶段运行必须同时具备两段耗时；缺失耗时是未知，实际记录的零值有效。确认通过检查比例以声明的检查数为分母。CLI 使用仅在可选 CLI 组观察。运行失败与验收失败分别记录。')}</p></details></section>`;
    })
    .join('');
  const states = {
    recorded: t('Record available', '记录可用'),
    missing: t('Missing', '缺失'),
    invalid: t('Invalid', '无效'),
  };
  const records = table(
    [
      t('Scenario', '场景'),
      t('Treatment / repeat', '处理组 / 重复编号'),
      t('Planned file', '计划文件'),
      t('Record state', '记录状态'),
      t('Reason', '原因'),
    ],
    report.records.map(
      (record) =>
        '<tr>' +
        cell(escape(scenarios[record.scenario] ?? record.scenario)) +
        cell(`${escape(arms[record.arm] ?? record.arm)} / ${escape(record.rep)}`) +
        cell(escape(record.file), 'code') +
        cell(escape(states[record.state] ?? record.state)) +
        cell(record.reason ? escape(record.reason) : '—') +
        '</tr>',
    ),
  );
  const experiment = report.experiment;
  const identity = experiment
    ? `<dl>${[
        [t('Experiment', '实验'), experiment.id],
        [t('Requested model', '请求模型'), experiment.model],
        [t('Requested reasoning effort', '请求推理强度'), experiment.effort],
        [t('Pinned action', '固定 action'), experiment.action],
        [t('Source revision', '源码版本'), experiment.sourceRevision],
      ]
        .map(([label, value]) => `<dt>${label}</dt><dd class="code">${escape(value)}</dd>`)
        .join(
          '',
        )}</dl><h3>${t('Frozen material hashes', '冻结材料摘要')}</h3><pre>${escape(JSON.stringify(experiment.materials, null, 2))}</pre>`
    : `<p>${t('This legacy array plan is for fixture diagnostics only. It does not supply a frozen experiment identity for a formal treatment comparison.', '此旧式数组计划仅用于夹具诊断，没有用于正式处理组比较的冻结实验身份。')}</p>`;
  const unexpected = report.unexpectedFiles.length
    ? `<ul>${report.unexpectedFiles.map((file) => `<li class="code">${escape(file)}</li>`).join('')}</ul>`
    : `<p>${t('No unexpected result files were found.', '未发现计划之外的结果文件。')}</p>`;
  return `<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; connect-src 'none'"><meta name="referrer" content="no-referrer"><title>${t('clinx recorded benchmark results', 'clinx 已记录基准结果')}</title>
<style>
:root{color-scheme:light;--ink:#1d2939;--muted:#657285;--line:#e0e5ee;--accent:#6455d9}*{box-sizing:border-box}body{margin:0;background:#f6f7fb;color:var(--ink);font:15px/1.7 system-ui,-apple-system,"Segoe UI","PingFang SC",sans-serif}main{max-width:1320px;margin:0 auto;padding:40px 30px 70px}header{margin-bottom:28px}.brand{font-size:24px;letter-spacing:-1px}.brand span{color:var(--accent)}h1{font-size:31px;line-height:1.35;margin:16px 0 12px}h2{font-size:20px;margin:0 0 5px}h3{font-size:15px;margin:20px 0 8px}p{margin:12px 0}.muted,small{color:var(--muted)}.card{background:white;border:1px solid var(--line);border-radius:11px;padding:24px;margin-bottom:22px}.purpose{display:inline-block;font-size:12px;padding:4px 10px;border-radius:6px;background:#ece9fb;color:#5b4bbf}.notice{border-left:4px solid var(--accent);padding:10px 16px;background:#eeecfa}.table-scroll{overflow-x:auto;margin:20px 0}table{border-collapse:collapse;width:100%;min-width:960px;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:13px 12px;text-align:left;vertical-align:top}thead th{background:#f8f9fc;font-size:11px;color:var(--muted);font-weight:600}tbody th{min-width:140px;font-weight:600}.pass{color:#287245}.fail{color:#a44735}.unknown{color:#737b89}small{display:block;font-size:11px;white-space:nowrap}.code,pre{font:12px/1.7 ui-monospace,SFMono-Regular,Consolas,monospace;overflow-wrap:anywhere}pre{white-space:pre-wrap;background:#f7f8fc;border-radius:7px;padding:16px}summary{cursor:pointer;color:var(--accent);font-size:13px}details{margin:18px 0}details[open]>summary{margin-bottom:12px}dl{display:grid;grid-template-columns:180px 1fr;gap:7px 20px}dt{font-size:12px;color:var(--muted)}dd{margin:0;min-width:0}li{margin:5px 0}.reason{white-space:pre-wrap}footer{font-size:12px;color:var(--muted);padding-top:12px}:focus-visible{outline:3px solid #a498ef;outline-offset:3px}@media(max-width:700px){main{padding:24px 16px}.card{padding:18px}h1{font-size:25px}dl{grid-template-columns:1fr;gap:3px}dd{margin-bottom:10px}th,td{padding:11px 9px}}@media print{table{min-width:0}body{background:white}main{max-width:none;padding:0}.card{break-inside:avoid;box-shadow:none}.table-scroll{overflow:visible}}
</style></head><body><main>
<header><div class="brand"><strong>clinx<span>.</span></strong></div><h1>${t('Recorded benchmark results', '已记录的基准结果')}</h1><span class="purpose">${experiment ? t('Versioned experiment plan', '版本化实验计划') : t('Fixture diagnostics only', '仅用于夹具诊断')}</span><p class="muted">${t('Snapshot generated: ', '快照生成时间：')}${escape(report.generatedAt)} · ${t('Planned runs: ', '计划运行数：')}${count(report.planned)}</p><p>${t('Read the results already present in one selected experiment directory. These descriptive tables retain every planned run and show missing or unresolved evidence explicitly.', '读取一个指定实验目录中已有的结果。以下描述性汇总保留全部计划运行，并明确展示缺失与未决证据。')}</p></header>
<p class="notice">${t('Confirmed passes use all planned runs as the denominator. The pass rate stays unknown until every verdict exists. Small samples do not establish a quality, speed or cost advantage.', '确认通过比例以全部计划运行作为分母；全部结论已知前，通过率保持未知。少量样本不能证明质量、速度或成本收益。')}</p>
${scenarioSections}
<section class="card"><h2>${t('Every planned run', '全部计划运行')}</h2><p class="muted">${t('“Record available” is a file-validation state, not a passing verdict. Acceptance counts are shown above; the aggregate does not expose individual run verdicts. Missing and invalid records remain in the planned denominator.', '“记录可用”表示文件校验状态，不代表通过。验收计数见上表；聚合结果不提供逐次运行结论。缺失与无效记录仍保留在计划分母中。')}</p>${records}<details><summary>${t('Unexpected result files — excluded from the comparison', '计划之外的结果文件 — 已从比较中排除')}</summary>${unexpected}</details></section>
<section class="card"><h2>${t('Experiment identity and limits', '实验身份与边界')}</h2>${identity}<p>${t('The shared aggregator checks recorded experiment, input, runtime and runner-image consistency before pooling formal results, and requires the complete supported evaluator contract. Hashes bind recorded bytes; they are not execution attestations or proof of the provider’s model identity. This report does not regrade submissions or inspect tool traces.', '共享聚合器在合并正式结果前核对已记录的实验、输入、运行时与运行镜像一致性，并要求受支持的完整评估器契约。摘要绑定记录字节，不认证执行，也不证明服务商实际模型身份。本报告不重新评分提交，不审查工具轨迹。')}</p><p>${t('Unavailable configuration, execution permissions, runtime observations or independent semantic review cannot be supplied by this viewer. Preserve their unknown status. Knowledge exercises, local usage metrics and JUnit comparisons answer different questions and are not combined into this benchmark.', '查看器不能补齐不可用的配置、执行权限、运行时观察或独立语义评审，相关未知状态应保留。知识练习、本地使用指标与 JUnit 对比回答不同问题，不合并到此基准结果中。')}</p><details><summary>${t('Aggregator note', '聚合器说明')}</summary><p>${escape(report.note)}</p></details></section>
<footer>${t('Offline snapshot · no scripts, external assets or network requests. No candidate command was executed and no experiment or release configuration was changed. Open a newly generated report to see later records. Review identifiers and recorded error details before sharing.', '离线快照 · 无脚本、外部资源或网络请求。未执行候选命令，未修改实验或发布配置。后续记录需重新生成报告后查看；共享前请核对标识与已记录的错误详情。')}</footer>
</main></body></html>\n`;
}
