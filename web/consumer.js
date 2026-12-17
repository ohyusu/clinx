// The server selects one observation and any comparable, applicable HTTP check.
// Never infer a comparison from the names, order or free text of other checks.
export function inspectionForAction({ cells, action }) {
  const required = cells.filter((c) => c.criterion.category !== 'explore');
  if (action === 'trace-service' || action === 'trace-both') {
    const both = action === 'trace-both';
    return required.find((c) => {
      const { direct, event, focus, trace } = c.inspection ?? {};
      if (
        both &&
        (c.criterion.subject !== 'web' ||
          c.state !== 'fail' ||
          focus !== 'request' ||
          !['different', 'absent'].includes(trace?.request) ||
          !Number.isSafeInteger(event) ||
          event <= 0 ||
          direct?.event !== event ||
          trace.direct !== direct.check)
      )
        return false;
      return (
        direct?.outcome === 'fail' &&
        required.some(
          (d) =>
            d.criterion.subject === 'api' &&
            d.state === 'fail' &&
            d.combination === c.combination &&
            d.check === direct.check &&
            (!both ||
              d.facts?.some(
                (f) =>
                  f.event === event &&
                  f.outcome === 'fail' &&
                  f.method === 'automated' &&
                  !f.consumer,
              )),
        )
      );
    });
  }
  const focus = {
    'check-components': 'components',
    'collect-evidence': 'uncertain',
    reproduce: 'uncertain',
    'trace-client': 'request',
    'trace-response': 'response',
    'trace-render': 'render',
    'trace-selection': 'selection',
    'trace-outcome': 'outcome',
  }[action];
  if (!focus) return;
  const state = action === 'collect-evidence' ? 'unknown' : 'fail';
  return required.find(
    (c) =>
      c.inspection?.focus === focus &&
      (focus === 'components' || c.state === state) &&
      (!action.startsWith('trace-') || c.criterion.subject === 'web'),
  );
}

const selection = {
  retained: '最终选项与最后一次选择一致',
  changed: '最终选项与最后一次选择不同',
  unavailable: '无法核对最终选项',
};
const comparison = {
  matched: '符合预期',
  different: '不符',
  unknown: '未确认',
  unchecked: '未设置检查',
};
const outcome = { pass: '通过', fail: '失败', unknown: '未确认' };

function requestText({ request, missing, changed, extra }, brief = false) {
  if (request !== 'different')
    return {
      matched: '符合预期',
      absent: '未观察到同路径请求',
      ambiguous: '同路径请求有多条，无法确定',
      unknown: '未确认',
    }[request];
  const parts = [];
  if (missing.length) parts.push('缺少 ' + (brief ? missing[0] : missing.join('、')));
  if (changed.length) parts.push('参数 ' + (brief ? changed[0] : changed.join('、')) + ' 不符');
  if (extra) parts.push('多出 ' + extra + ' 个参数');
  if (!parts.length) return '请求与预期不完全一致';
  return brief ? '请求' + parts[0] : parts.join('，');
}

function componentText(components, state) {
  return components
    .filter((c) => c.state === state)
    .map((c) => c.id)
    .join('、');
}

function arrayDifference(issue) {
  if (issue?.expected !== 'array' || issue.received !== 'array') return '';
  const field = issue.field || '第 ' + issue.index + ' 项';
  if (issue.length === 'longer') return field + ' 数组过长';
  if (issue.length === 'shorter') return field + ' 数组过短';
  return '';
}

function summary({ focus, trace, direct, components }, service) {
  const array = arrayDifference(trace.responseIssue);
  const response = array ? '浏览器响应中的 ' + array : '浏览器响应' + comparison[trace.response];
  if (service) return '同次直连失败，' + response;
  switch (focus) {
    case 'components': {
      const changed = components.find((c) => c.state === 'different');
      if (changed) return '加载的 ' + changed.id + ' 与本版不同';
      const missing = components.find((c) => c.state === 'unknown');
      return missing ? '未确认 ' + missing.id + ' 的加载版本' : '实际加载版本待核对';
    }
    case 'request':
      return (trace.selection === 'retained' ? '选项保留，' : '') + requestText(trace, true);
    case 'response':
      return trace.status !== null && (trace.status < 200 || trace.status >= 300)
        ? '浏览器收到 HTTP ' + trace.status
        : (direct?.outcome === 'pass' ? '同次直连通过，' : '') +
            (array ? response : '浏览器收到的响应不符');
    case 'selection':
      return '请求与列表符合预期，但未保留筛选条件';
    case 'outcome':
      return '请求、响应与页面均符合预期，点开后的结果不符';
    case 'render':
      return '浏览器响应符合预期，页面显示不符';
    case 'matched':
      return '本次浏览器检查通过';
    default:
      return trace.request === 'ambiguous' ? requestText(trace) : '尚不能确定差异发生在哪一步';
  }
}

function pairedSummary(trace, h) {
  const detail = requestText(trace);
  const request =
    trace.request === 'absent'
      ? '浏览器未观察到同路径请求'
      : (detail.startsWith('请求') ? '页面' : '页面请求') + detail;
  return h('strong', '', request + '。', h('br', ''), '按预期参数直连仍失败。');
}

export function consumerPanel({ inspection, combination, check }, { h, open, service, both }) {
  if (!inspection) return null;
  const { event, trace, components, direct } = inspection;
  const list = h('dl', '');
  function row(label, value, emphasis = false) {
    list.append(h('dt', '', label), h('dd', emphasis ? 'difference' : '', value));
  }
  const different = componentText(components, 'different');
  const unknown = componentText(components, 'unknown');
  const versions = [
    different && '与本版不同 · ' + different,
    unknown && '未确认 · ' + unknown,
  ].filter(Boolean);
  row('加载版本', versions.join('，') || components.length + ' 项与本版一致', versions.length > 0);
  if (trace.selection !== 'unchecked') row('选项', selection[trace.selection]);
  const status = trace.status === null ? '' : ' · HTTP ' + trace.status;
  row(
    '请求',
    requestText(trace) + status,
    trace.request !== 'matched' ||
      (trace.status !== null && (trace.status < 200 || trace.status >= 300)),
  );
  const error = trace.responseIssue;
  const kinds = {
    string: '字符串',
    number: '数字',
    boolean: '布尔值',
    object: '对象',
    array: '数组',
    null: 'null',
  };
  const difference = !error
    ? ''
    : error === 'invalid-json'
      ? 'JSON 格式无效'
      : arrayDifference(error) ||
        (error.field || '第 ' + error.index + ' 项') +
          (error.received === 'missing'
            ? ' 缺失'
            : error.received === error.expected
              ? ' 的值不符'
              : ' 应为' + kinds[error.expected] + '，收到' + kinds[error.received]);
  row(
    '响应内容',
    trace.response === 'unknown' && trace.request === 'different'
      ? '请求不符，未核对'
      : difference || comparison[trace.response],
    trace.response === 'different',
  );
  row(
    '页面显示',
    comparison[trace.render] + (trace.renderIssue ? ' · 第 ' + trace.renderIssue + ' 项' : ''),
    trace.render === 'different',
  );
  if (trace.outcome)
    row(
      '点开后的结果',
      trace.outcome === 'skipped' ? '前置检查未通过，未点开' : comparison[trace.outcome],
      trace.outcome === 'different',
    );
  row(
    '直连接口',
    direct ? outcome[direct.outcome] + ' · ' + direct.check + ' #' + direct.event : '无适用对照',
    direct?.outcome === 'fail',
  );
  const panel = h(
    'details',
    'consumer',
    h(
      'summary',
      '',
      both ? pairedSummary(trace, h) : h('strong', '', summary(inspection, service)),
      h(
        'span',
        'sub',
        both
          ? '同次对照 #' +
              event +
              ' · ' +
              combination +
              '/' +
              check +
              ' 与 ' +
              combination +
              '/' +
              direct.check
          : '浏览器对照 #' + event + ' · ' + combination + '/' + check,
      ),
    ),
    list,
    h(
      'p',
      'sub',
      both
        ? '页面请求和预期参数下的直连检查都未通过。仅凭这次对照无法判断两者的先后或因果关系。'
        : inspection.focus === 'components'
          ? '加载版本未核对一致，本条记录不计入本版结果。'
          : direct
            ? '直连使用预期参数，按同一组响应字段检查。一次观察无法确定原因。'
            : '只对照计划中指定的内容。一次观察无法确定原因。',
    ),
  );
  panel.open = Boolean(open);
  return panel;
}
