import type { WorkScope } from './scope.js';
export { requestedReproduction } from './scope.js';
import type { Pin, CodeGraph } from './graph.js';
import type { SuggestedCase } from './intent.js';

export interface Action {
  id: string;
  label: string;
  depends: string[];
  reads: string[];
  writes: string[];
  resources: string[];
  requires: 'read' | 'run' | 'change' | 'review';
  risk: 'high' | 'medium' | 'low';
  cost: 'high' | 'medium' | 'low';
  invalidatedBy: string[];
  covers: string[];
}
const rank = { low: 0, medium: 1, high: 2 };
function collision(a: Action, b: Action) {
  const shares = (xs: string[], ys: string[]) =>
    xs.some((x) =>
      ys.some(
        (y) => x === y || x === '*' || y === '*' || x.startsWith(y + '/') || y.startsWith(x + '/'),
      ),
    );
  return (
    shares(a.writes, [...b.writes, ...b.reads]) ||
    shares(b.writes, a.reads) ||
    shares(a.resources, b.resources) ||
    [a, b].some((x) => x.resources.includes('*') || x.writes.includes('*'))
  );
}
/** Topological waves are conditional forecasts. Only ready actions have
 * satisfied prerequisites. No command or grant is produced here. */
export function schedule(
  actions: Action[],
  done: string[] = [],
  allowed: Action['requires'][] = ['read'],
) {
  const names = new Set(actions.map((a) => a.id));
  if (
    names.size !== actions.length ||
    actions.length > 256 ||
    done.some((id) => !names.has(id)) ||
    actions.some((a) => a.depends.some((id) => !names.has(id)))
  )
    throw new Error('Unknown, duplicate or excessive plan entries');
  const completed = new Set(done);
  if (actions.some((a) => completed.has(a.id) && a.depends.some((id) => !completed.has(id))))
    throw new Error('Completion references an unfinished prerequisite');
  const priority = (a: Action, b: Action) =>
    rank[b.risk] - rank[a.risk] || rank[a.cost] - rank[b.cost] || a.id.localeCompare(b.id);
  const waiting = actions.filter((a) => !completed.has(a.id));
  const ready = waiting
    .filter((a) => allowed.includes(a.requires) && a.depends.every((id) => completed.has(id)))
    .sort(priority);
  const waves: string[][] = [];
  while (completed.size < names.size) {
    const wave: Action[] = [];
    for (const action of waiting
      .filter((a) => !completed.has(a.id) && a.depends.every((id) => completed.has(id)))
      .sort(priority)) {
      if (!wave.some((entry) => collision(entry, action))) wave.push(action);
    }
    if (!wave.length)
      throw new Error(
        'Cyclic prerequisites. Resolve the interface first or use a joint integration step.',
      );
    waves.push(wave.map((a) => a.id));
    for (const a of wave) completed.add(a.id);
  }
  return { waves, ready: ready.map((a) => a.id) };
}

export interface Hypothesis {
  cause: string;
  refute: string;
  controls: Pin[];
}
export function makePlan(
  cases: SuggestedCase[],
  suggestions: Pin[],
  graph: CodeGraph,
  scope: WorkScope,
  greenfield = false,
) {
  if (greenfield && scope.outcome === 'delivery') {
    const actions: Action[] = [];
    const add = (
      id: string,
      label: string,
      requires: Action['requires'],
      inputs: string[],
      covers: string[] = [],
    ) => {
      const prior = actions.at(-1);
      actions.push({
        id,
        label,
        depends: prior ? [prior.id] : [],
        reads: inputs,
        writes: requires === 'change' ? ['*'] : [],
        resources: requires === 'run' || requires === 'change' ? ['*'] : [],
        requires,
        risk: requires === 'read' ? 'low' : 'high',
        cost: requires === 'change' ? 'high' : 'medium',
        invalidatedBy: inputs,
        covers,
      });
    };
    const all = cases.map((c) => c.id);
    add('specify', '先用一组具体输入确认谁能做什么、何时算成功、遇到冲突时怎么办', 'read', [
      'revision',
    ]);
    add(
      'build',
      '确认授权边界后，把目标、反例和保护项交给开发，在空目录实现可安装的完整路径',
      'change',
      ['revision', 'authority'],
    );
    add('install', '按交付说明在独立干净目录安装并从实际入口打开，核实加载版本', 'run', [
      'revision',
      'authority',
      'candidate',
      'runtime',
    ]);
    add(
      'verify',
      '从真实使用入口观察正常、失败和相邻操作，再与独立记录核对',
      'run',
      ['candidate', 'runtime', 'data', 'oracle'],
      all.filter((id) => id !== 'booking-restart'),
    );
    add(
      'restart',
      '核对重新打开与重启后的结果，记录恢复边界和无法验证的部分',
      'run',
      ['candidate', 'data', 'runtime'],
      all.filter((id) => id === 'booking-restart'),
    );
    add(
      'review',
      '将目标和当前交付交给复验人，核对未覆盖项和实际差异',
      'review',
      ['revision', 'candidate', 'observations'],
      all,
    );
    return { actions, ...schedule(actions), hypotheses: [] as Hypothesis[], controls: [] as Pin[] };
  }
  const path = (p: Pin) => p.source + '/' + p.path;
  const selected = new Set(suggestions.map(path));
  const relevant = graph.nodes.filter((n) => selected.has(path(n)));
  const links = graph.edges.filter((edge) => edge.evidence.some((p) => selected.has(path(p))));
  const controls = [
    ...new Map(
      [...suggestions, ...links.flatMap((l) => l.evidence)].map((p) => [path(p), p]),
    ).values(),
  ].slice(0, 12);
  const group = (tag: string) =>
    controls.filter((p) => graph.nodes.some((n) => path(n) === path(p) && n.signals.includes(tag)));
  const hypotheses: Hypothesis[] = [];
  if (cases.some((c) => c.id.startsWith('pagination-')) || links.some((e) => e.kind === 'calls')) {
    hypotheses.push(
      {
        cause: '页面发出的请求与用户选择不同',
        refute: '在出错步骤核对实际请求，确认参数完整且未被代理改写。',
        controls: group('request'),
      },
      {
        cause: '服务端处理顺序或数据范围不符合预期',
        refute:
          scope.outcome === 'delivery'
            ? '直接用同一数据和身份重放请求，核对完整结果与边界。'
            : '核对已有请求记录的数据、身份和返回边界。缺少记录时结论待定。',
        controls: group('route'),
      },
    );
  }
  if (cases.some((c) => c.id.startsWith('once-')))
    hypotheses.push({
      cause: '不同入口对同一业务发生重复记账',
      refute: '对照各入口的业务标识与独立账本，验证同次只产生一笔。',
      controls: group('write'),
    });
  if (cases.some((c) => c.id === 'file-output-counterexample')) {
    hypotheses.push({
      cause: '写入与恢复位置不一致。进度落后可能重复，进度超前或覆盖旧文件可能遗漏',
      refute: '核对同一批次中断时的实际文件和已提交进度，再比较重试与正常完成的编号、顺序和内容。',
      controls: suggestions.map(({ source, path, line, digest }) => ({
        source,
        path,
        line,
        digest,
      })),
    });
  }
  if (controls.length)
    hypotheses.push({
      cause: '实际运行的版本与选定代码不一致',
      refute: '逐项核对加载的制品摘要、服务实例、路由和消费记录。',
      controls,
    });
  const actions: Action[] = [];
  const readIds: string[] = [];
  for (const [index, node] of relevant.entries()) {
    const id = 'trace-' + (index + 1);
    readIds.push(id);
    actions.push({
      id,
      label: '核对 ' + node.path + ' 的入口、调用方和保护范围',
      depends: [],
      reads: [path(node)],
      writes: [],
      resources: [],
      requires: 'read',
      risk: node.signals.includes('policy') ? 'high' : 'medium',
      cost: 'low',
      covers: [],
      invalidatedBy: [node.digest],
    });
  }
  const all = cases.map((c) => c.id);
  const inputs = controls.map(path);
  // A patch is independently useful even when no runnable candidate
  // may be built. In proposal mode the diff stays in the response.
  if (scope.outcome === 'patch') {
    const textOnly = scope.edit === 'proposal';
    if (scope.explain)
      actions.push({
        id: 'explain-cause',
        label: '先交代原因、依据、反证、未知与复查路径，区分推断和已观察的现象',
        depends: readIds,
        reads: inputs,
        writes: [],
        resources: [],
        requires: 'read',
        risk: 'low',
        cost: 'low',
        covers: [],
        invalidatedBy: ['revision', ...controls.map((p) => p.digest)],
      });
    actions.push(
      {
        id: 'draft-patch',
        label: textOnly
          ? '从原始版本起草补丁文本，只放在答复中，不写文件或执行命令'
          : '核对写入权限与原始版本后，仅准备请求范围内的改动，不运行命令',
        depends: readIds,
        reads: inputs,
        writes: textOnly ? [] : ['*'],
        resources: textOnly ? [] : ['*'],
        requires: textOnly ? 'read' : 'change',
        risk: textOnly ? 'low' : 'high',
        cost: 'medium',
        covers: [],
        invalidatedBy: ['revision', 'authority', ...controls.map((p) => p.digest)],
      },
      {
        id: 'inspect-patch',
        label: '交回基准、差异、影响范围和保护项。标明尚未执行的检查与剩余风险',
        depends: scope.explain ? ['explain-cause', 'draft-patch'] : ['draft-patch'],
        reads: ['diff', ...inputs],
        writes: [],
        resources: [],
        requires: 'read',
        risk: 'medium',
        cost: 'low',
        covers: [],
        invalidatedBy: ['revision', 'diff'],
      },
    );
    return { actions, ...schedule(actions), hypotheses, controls };
  }
  if (scope.outcome === 'explanation') {
    if (scope.run !== 'none')
      actions.push({
        id: 'reproduce',
        label:
          scope.run === 'local-tests'
            ? '仅在核实运行授权、参数和副作用后使用已有本机测试，不安装、不启动服务、不联网'
            : '先核对授权与可恢复条件，再在指定范围复现，不修改源码',
        depends: readIds,
        reads: inputs,
        writes: [],
        resources: ['*'],
        requires: 'run',
        risk: 'high',
        cost: 'medium',
        covers: [],
        invalidatedBy: ['revision', 'authority', 'runtime', 'data'],
      });
    actions.push({
      id: 'explain',
      label:
        scope.run === 'none'
          ? '依据已有源码和记录说明原因、反证及仍缺的事实，不执行工程命令或修改文件'
          : '注明实际运行的范围和未验证项，交回定位依据、反证和未知项，不修复',
      depends: scope.run === 'none' ? readIds : ['reproduce'],
      reads: inputs,
      writes: [],
      resources: [],
      requires: 'read',
      risk: 'low',
      cost: 'low',
      invalidatedBy: ['revision', 'observations'],
      covers: [],
    });
    return { actions, ...schedule(actions), hypotheses, controls };
  }
  actions.push({
    id: 'reproduce',
    label: cases.find((c) => c.kind === 'counterexample')?.observe ?? '在隔离环境复现',
    depends: readIds,
    reads: inputs,
    writes: [],
    resources: ['*'],
    requires: 'run',
    risk: 'high',
    cost: 'medium',
    covers: cases.filter((c) => c.kind === 'counterexample').map((c) => c.id),
    invalidatedBy: ['candidate', 'runtime', 'data'],
  });
  actions.push({
    id: 'repair',
    label: '仅在复现并确认归属后修改能解释失败的最小控制点',
    depends: ['reproduce'],
    reads: inputs,
    writes: ['*'],
    resources: ['*'],
    requires: 'change',
    risk: 'high',
    cost: 'medium',
    covers: [],
    invalidatedBy: ['revision', 'authority', 'failure'],
  });
  actions.push({
    id: 'verify',
    label: '独立复查实际结果、反例和相邻行为',
    depends: ['repair'],
    reads: inputs,
    writes: [],
    resources: ['*'],
    requires: 'run',
    risk: 'high',
    cost: 'medium',
    covers: all,
    invalidatedBy: ['runtime', 'candidate', 'data', 'oracle'],
  });
  actions.push({
    id: 'review',
    label: '核对通过范围、未覆盖项和剩余风险',
    depends: ['verify'],
    reads: ['observations'],
    writes: [],
    resources: [],
    requires: 'review',
    risk: 'medium',
    cost: 'low',
    covers: all,
    invalidatedBy: ['revision', 'candidate', 'observations'],
  });
  return { actions, ...schedule(actions), hypotheses, controls };
}

/** Prefer smaller safe control sets, then the option touching fewer shared
 * resources. Lack of observed coverage always prevents a repair proposal. */
export function minimumChange(
  required: string[],
  candidates: { id: string; covers: string[]; writable: boolean; shared: boolean }[],
) {
  if (!required.length || new Set(candidates.map((c) => c.id)).size !== candidates.length)
    throw new Error('Provide required behaviors and distinct controls');
  const permitted = candidates.filter(
    (c) => c.writable && c.covers.some((id) => required.includes(id)),
  );
  if (permitted.length > 16) return { state: 'narrow' as const, selected: [] };
  const wanted = new Set(required);
  let best: string[] | undefined;
  let shared = Infinity;
  for (let mask = 1; mask < 2 ** permitted.length; mask++) {
    const entries = permitted.filter((_, i) => (mask & (1 << i)) !== 0);
    if (best && entries.length > best.length) continue;
    const covered = new Set(entries.flatMap((c) => c.covers));
    if ([...wanted].some((id) => !covered.has(id))) continue;
    const cost = entries.filter((c) => c.shared).length;
    if (!best || entries.length < best.length || shared > cost) {
      best = entries.map((c) => c.id);
      shared = cost;
    }
  }
  return { state: best ? ('proposed' as const) : ('unresolved' as const), selected: best ?? [] };
}

export function nextRepair(
  history: { basis: string; failures: string[]; evidence: string[] }[],
  budget = 2,
) {
  if (!Number.isSafeInteger(budget) || budget < 0) throw new Error('Invalid repair budget');
  const current = history.at(-1);
  if (!current || !current.failures.length) return 'inspect';
  if (history.length - 1 >= budget) return 'budget';
  const before = history.slice(0, -1).filter((row) => row.basis === current.basis);
  if (
    before.some(
      (row) =>
        row.failures.every((f) => current.failures.includes(f)) &&
        current.evidence.every((e) => row.evidence.includes(e)),
    )
  )
    return 'no-progress';
  return 'propose';
}
