import { digest } from '../identity.js';
import { validateProbeRoutes } from '../probe.js';
import { candidateId, goalId, matchesBuild, type CellResult, type Result } from '../verify.js';
import type { Plan } from './plan.js';

export interface Recommendation {
  status: 'suggested' | 'clear' | 'uncertain';
  reason: string;
  edits: string[];
  outputs: string[];
  components: string[];
}

type Probe = Plan['probes'][number];
type Trial = Probe['tests'][number];
const key = (group: string, check: string) => group + '/' + check;
function hold(reason: string, status: 'uncertain' | 'clear' = 'uncertain'): Recommendation {
  return { status, reason, edits: [], outputs: [], components: [] };
}

// Query parameters and assertion order are significant here. A passing default
// request on the same service is not a control for a failed filtered request.
function control(
  probe: Probe,
  test: Extract<Trial, { kind: 'browser' }>,
  row: CellResult,
  cells: Map<string, CellResult>,
) {
  const inspection = row.inspection;
  const direct = inspection?.direct;
  if (!inspection || !direct || !test.responseAssertions?.length || !test.expectedRequest) return;
  const matches = probe.tests.filter(
    (other) =>
      other.kind === 'http' &&
      other.path === test.expectedRequest &&
      other.status === 200 &&
      digest(other.assertions) === digest(test.responseAssertions),
  );
  if (
    matches.length !== 1 ||
    matches[0]!.check !== direct.check ||
    inspection.trace.direct !== direct.check
  )
    return;
  const peer = cells.get(key(probe.combination, direct.check));
  const fact = row.facts[0]!;
  if (
    !peer ||
    !fact.consumer ||
    digest(fact.consumer) !== digest(inspection.trace) ||
    direct.event !== fact.event ||
    inspection.event !== fact.event ||
    peer.state !== direct.outcome ||
    peer.facts[0]!.consumer ||
    inspection.components.some((c) => c.state !== 'matched')
  )
    return;
  return peer;
}

function scope(plan: Plan, selected: Set<string>, page: boolean, service: boolean): Recommendation {
  const parts = plan.build.components;
  const targets = parts.filter((c) => selected.has(c.id));
  const fixed = new Set([
    plan.build.configuration,
    ...parts.map((c) => c.recipe),
    ...plan.host.inputs,
    ...(plan.buildCommand?.inputs ?? []),
  ]);
  const writable = [...new Set(plan.writable)];
  const artifacts = new Set(parts.map((c) => c.artifact));
  if (
    writable.some((p) => fixed.has(p)) ||
    (plan.buildCommand && parts.some((c) => c.source.some((p) => artifacts.has(p))))
  )
    return hold('可写范围与固定输入冲突，或构建产物和源文件重叠。请先核对配置。');
  const sources = targets.map((c) => c.source.filter((p) => !fixed.has(p)));
  const needed = new Set([...sources.flat(), ...targets.map((c) => c.artifact)]);
  if (
    !targets.length ||
    sources.some((paths) => !paths.length) ||
    [...needed].some((p) => !writable.includes(p))
  )
    return hold('定位到的组件缺少可改源文件，或所需文件超出已配置的可写范围。请先核对文件权限。');
  if (
    parts.some((c) => !selected.has(c.id) && [c.artifact, ...c.source].some((p) => needed.has(p)))
  )
    return hold('目标文件还属于其他组件，暂时无法单独限定修改范围。请核对共享文件。');
  // The build command is indivisible and may regenerate all its authorized outputs.
  // None of those outputs may enter the editor's scope.
  const outputs = plan.buildCommand ? writable.filter((p) => artifacts.has(p)) : [];
  const edits = writable.filter((p) => needed.has(p) && !outputs.includes(p));
  const reason =
    page && service
      ? '浏览器发出的请求与预期不同，按预期请求直连服务也未通过。建议同时检查页面和服务。'
      : page
        ? '浏览器发出的请求与预期不同，同批直连检查通过。建议先检查页面如何发出请求。'
        : '浏览器发出了预期请求，但响应不符，同批直连检查也未通过。建议先检查对应服务。';
  return { status: 'suggested', reason, edits, outputs, components: targets.map((c) => c.id) };
}

// Only a fresh isolated reproduction is eligible. The caller binds this plan
// to the captured files. A suggestion never authorizes a write or a build.
export function recommend(
  plan: Plan,
  result: Result,
  initiators?: ReadonlyMap<string, string>,
): Recommendation {
  const { work, content } = result;
  const stale = '工作、检查批次或实际加载的组件版本不一致。请对当前版本重新复现。';
  const gap = '自动检查缺少完整、唯一的有效结果。请补齐检查并重新复现。';
  const parity = '缺少同批、同请求且断言一致的直连对照。请核对请求参数和检查条件。';
  const uncertain = '现有结果无法区分请求、响应或显示问题。请核对浏览器与直连记录。';
  if (!result.complete || work.pending || work.archived || !content) return hold(gap);
  const parts = plan.build.components;
  const ids = new Set(parts.map((c) => c.id));
  if (
    work.work !== plan.work ||
    candidateId(content) !== work.candidate ||
    ids.size !== parts.length ||
    ids.size !== content.components.length ||
    content.components.some((c) => !ids.has(c.id))
  )
    return hold(stale);

  const policy = goalId(work);
  const cells = new Map<string, CellResult>();
  const failed = new Set<CellResult>();
  for (const row of result.cells) {
    if (row.criterion.method !== 'automated') continue;
    if (row.state === 'conflict') return hold('同一项检查出现冲突结果。请核对运行环境并重新复现。');
    if (
      row.inspection?.focus === 'components' ||
      row.excluded.some((x) => x.reason === 'wrong-components')
    )
      return hold(stale);
    const fact = row.facts[0];
    const index = key(row.combination, row.check);
    if (
      row.state === 'unknown' ||
      !fact ||
      row.facts.length !== 1 ||
      row.excluded.length ||
      cells.has(index)
    )
      return hold(gap);
    if (
      fact.candidate !== work.candidate ||
      fact.rev !== work.rev ||
      fact.window !== work.window ||
      fact.policy !== policy ||
      !matchesBuild(fact, content) ||
      fact.outcome !== row.state ||
      fact.method !== 'automated' ||
      fact.check !== row.check ||
      fact.combination !== row.combination
    )
      return hold(stale);
    if (row.state === 'fail') {
      if (row.criterion.category === 'protect')
        return hold('保护项未通过。请先排查原有行为变化，暂不建议修改文件。');
      if (row.criterion.category === 'required') failed.add(row);
    }
    cells.set(index, row);
  }
  const seen = new Set<CellResult>();
  const roles = new Map<string, string>();
  for (const probe of plan.probes) {
    try {
      validateProbeRoutes(result.cells, parts, probe);
    } catch {
      return hold('检查计划和组件绑定不一致。请先核对路径、组件与检查项。');
    }
    for (const b of probe.bindings) {
      if (roles.has(b.id) && roles.get(b.id) !== b.kind)
        return hold('同一组件在不同检查中的用途不一致。请核对组件绑定。');
      roles.set(b.id, b.kind);
    }
    const first = cells.get(key(probe.combination, probe.tests[0]!.check))?.facts[0];
    for (const test of probe.tests) {
      const row = cells.get(key(probe.combination, test.check));
      if (!first || !row || seen.has(row)) return hold(gap);
      const fact = row.facts[0]!;
      if (
        fact.event !== first.event ||
        fact.route !== first.route ||
        fact.producer !== first.producer
      )
        return hold(stale);
      seen.add(row);
    }
  }
  if (!cells.size || seen.size !== cells.size) return hold(gap);
  if (!failed.size)
    return hold(
      [...cells.values()].some((c) => c.state === 'fail')
        ? '仅探索项未通过，没有复现需要修改的必需项问题。'
        : '本次自动检查均通过，未复现需要修改的问题。',
      'clear',
    );

  const selected = new Set<string>();
  const explained = new Set<CellResult>();
  let localResult = false;
  let page = false,
    service = false;
  for (const probe of plan.probes)
    for (const test of probe.tests) {
      if (test.kind !== 'browser') continue;
      const row = cells.get(key(probe.combination, test.check))!;
      if (!failed.has(row)) {
        if (row.state === 'pass' && row.inspection?.direct?.outcome === 'fail')
          return hold(uncertain);
        continue;
      }
      const peer = control(probe, test, row, cells);
      if (!peer) return hold(parity);
      const { focus, trace } = row.inspection!;
      if (trace.status === null || trace.render === 'unknown') return hold(uncertain);
      if (focus === 'selection')
        return hold('请求与列表符合预期，但原先选择的条件未保留。请核对页面的筛选状态。');
      if (focus === 'outcome') {
        if (
          !test.outcome ||
          trace.outcome !== 'different' ||
          trace.request !== 'matched' ||
          trace.response !== 'matched' ||
          trace.render !== 'matched' ||
          peer.state !== 'pass'
        )
          return hold(uncertain);
        // A local-only click can implicate one page if it is the only loaded
        // asset. The request initiator cannot identify another button's script.
        const assets = probe.bindings.filter((b) => b.kind === 'asset');
        const entry = assets.find((b) => b.path === test.path);
        if (
          assets.length !== 1 ||
          !entry ||
          !row.inspection!.components.some((c) => c.id === entry.id && c.state === 'matched')
        )
          return hold(
            '页面与接口结果一致，但点开后不符。当前有多个资源，无法唯一确定处理这次点击的文件。',
          );
        const guard = probe.tests.some((t) => {
          if (
            t.kind !== 'browser' ||
            !t.outcome ||
            t.path !== test.path ||
            t.expectedRequest === test.expectedRequest
          )
            return false;
          const main = test.steps.find((s) => s.action === 'click'),
            guardMain = t.steps.find((s) => s.action === 'click');
          if (
            !main?.reviewed ||
            main.reviewed.identity !== guardMain?.reviewed?.identity ||
            main.selector !== guardMain.selector ||
            t.steps.some((s) => s.action === 'select') ||
            !test.steps.some((s) => s.action === 'select')
          )
            return false;
          const other = cells.get(key(probe.combination, t.check));
          return (
            !!other &&
            other.criterion.category === 'protect' &&
            other.state === 'pass' &&
            other.inspection?.trace.outcome === 'matched' &&
            control(probe, t, other, cells)?.state === 'pass'
          );
        });
        if (!guard) return hold('点开的结果不符，还需要同一页面和服务上通过的正常操作做对照。');
        selected.add(entry.id);
        localResult = true;
        explained.add(row);
        continue;
      }
      if (focus === 'request' && trace.request === 'different') {
        // The response to a different query is deliberately ungraded.
        const assets = probe.bindings.filter((b) => b.kind === 'asset');
        const entry = assets.find((b) => b.path === test.path);
        const caller = initiators?.get(key(probe.combination, test.check));
        // A multi-asset page needs the top script from this exact trial.
        // An initiator never replaces the paired checks or the version checks.
        const source =
          assets.length === 1 ? entry : assets.find((b) => b !== entry && b.id === caller);
        if (
          !entry ||
          !source ||
          !row.inspection!.components.some((c) => c.id === source.id && c.state === 'matched')
        )
          return hold('无法从页面和加载的资源中唯一确定请求来源。请先核对页面组件。');
        selected.add(source.id);
        page = true;
      } else if (
        focus !== 'response' ||
        trace.request !== 'matched' ||
        trace.response !== 'different' ||
        peer.state !== 'fail'
      )
        return hold(uncertain);
      if (peer.state === 'fail') {
        if (!failed.has(peer)) return hold(uncertain);
        const services = probe.bindings.filter(
          (b) =>
            b.kind === 'service' && b.path.split('?')[0] === test.expectedRequest!.split('?')[0],
        );
        if (services.length !== 1) return hold('此请求无法唯一对应一个服务组件。请核对服务绑定。');
        selected.add(services[0]!.id);
        service = true;
        explained.add(peer);
      }
      explained.add(row);
    }
  if (explained.size !== failed.size)
    return hold('还有未被浏览器和直连对照解释的必需项失败，暂不能限定修改范围。');
  const resultScope = scope(plan, selected, page, service);
  if (localResult && resultScope.status === 'suggested') {
    const detail =
      '直连、页面请求、响应和显示均符合预期，点开后的结果不符。建议检查页面如何从当前行选取记录。';
    resultScope.reason =
      page || service ? resultScope.reason + ' 另有一项检查中，' + detail : detail;
  }
  return resultScope;
}
