import { discoverSources } from './workspace.js';
import { checkSuggestions } from './context/checks.js';
import { contextGraph } from './context/graph.js';
import { inferIntent } from './context/intent.js';
import { makePlan } from './context/plan.js';
import { z } from 'zod';
import { Brief, ScopeLimit, RequestedResult } from './schema.js';
import { reviewQuestions } from './context/requirements.js';
import { proposalFor } from './context/decision.js';
import { rehearsal } from './context/rehearsal.js';
import { digest, ensure } from './identity.js';
import { resultConflict } from './context/scope.js';

const Input = z
  .strictObject({
    limit: ScopeLimit.optional(),
    result: RequestedResult.optional(),
    goalSource: z.literal('selection').optional(),
    goal: z.string().trim().min(1).max(4000),
    brief: Brief.optional(),
    roots: z.array(z.string().min(1).max(4096)).max(12),
  })
  .refine((v) => !v.goalSource || v.brief, 'A suggested summary requires a document selection');
export type Assessment = Awaited<ReturnType<typeof assess>>;
export async function assess(input: z.input<typeof Input>) {
  const { goal, roots, brief, goalSource, limit, result } = Input.parse(input);
  const conflict = resultConflict({ detail: goal, limit, result });
  ensure(!conflict, 'RESULT_CONFLICT', conflict ?? 'Review the requested result.');
  const { files, sources, snapshot } = await discoverSources(roots);
  const gaps = new Set<string>();
  const projectState = files.length
    ? ('existing' as const)
    : sources.length && sources.every((s) => s.empty)
      ? ('empty' as const)
      : ('unread' as const);
  if (projectState === 'unread') gaps.add('没有读到支持的项目文件，请确认目标工程与可读范围。');
  if (new Set(sources.map((s) => s.name)).size !== sources.length)
    gaps.add('存在同名工程，使用来源标识和实际入口定位。');
  for (const source of sources)
    if (source.partial) gaps.add(source.id + ' 有未读取的项目内容，需核对读取范围。');
  const checks = checkSuggestions(files, gaps);
  if (!checks.length && projectState !== 'empty')
    gaps.add('未发现可建议的工程检查，请核对现有工具或人工验证入口。');
  // Only the user's instruction controls the proposed endpoint. A selected
  // document can refine search and examples, never expand permission.
  const direct = inferIntent(goal, goalSource, limit, result);
  const intent = direct.intent;
  const context = brief
    ? [
        goal,
        // An answer can omit the trigger named by its question. Use both as
        // discovery clues without treating an alternative as an instruction.
        ...brief.items
          .filter((i) => i.kind !== 'context')
          .flatMap((i) => (i.answer ? [i.quote, i.answer] : [i.quote])),
      ].join('\n')
    : goal;
  const combined = brief ? inferIntent(context, goalSource) : direct;
  const terms = combined.terms;
  // A selected excerpt can suggest additional examples. It cannot erase or
  // redefine the user's own requested checks, even with matching keywords.
  const cases = [
    ...direct.cases,
    ...combined.cases.filter((c) => !direct.cases.some((original) => original.id === c.id)),
  ];
  const topic = !goalSource && intent.scope.outcome === 'delivery' ? proposalFor(goal) : undefined;
  const trial = topic ? rehearsal(topic) : undefined;
  if (trial) intent.questions.unshift(trial.question);
  const greenfield = projectState === 'empty' && intent.scope.outcome === 'delivery';
  if (greenfield) {
    gaps.add('所选目录为空。请确认运行位置、消费入口和可用的开发工具，尚未创建或运行项目。');
    if (topic === 'allocation')
      cases.push({
        id: 'booking-restart',
        kind: 'neighbor',
        when: '在另一干净目录按交付说明安装，完成一次预约，重启服务后用原身份重新进入',
        expect:
          '无需依赖开发目录即可使用。原记录仍可查到，已确认的时段仍在占用，其他人无法重复取得',
        risk: '依赖开发机或重启后丢失已确认的记录',
        source: 'goal',
        signal: '预约',
        cost: 'high',
        state: 'proposed',
        observe: '核对独立安装的运行位置、两端读回与持久记录',
      });
  }
  if (brief) {
    intent.questions.unshift(...reviewQuestions(brief));
    if (brief.omitted) gaps.add('原文件有 ' + brief.omitted + ' 行不在解析范围内，请单独核对。');
    gaps.add('只依据已选摘录提出检查建议。原文件的完整性和决定需由持有原件的人核对。');
  }
  const { graph, suggestions, outputNext } = contextGraph(
    files,
    context,
    terms,
    greenfield ? new Set<string>() : gaps,
    sources.some((s) => s.partial),
    goalSource ? '' : goal,
    sources.length === 1 &&
      sources[0]!.partial &&
      Object.keys(sources[0]!.omissions).every((k) => k === 'link'),
  );
  const plan = makePlan(cases, suggestions, graph, intent.scope, greenfield);
  const next =
    outputNext ??
    plan.actions.find((a) => a.id === plan.ready[0])?.label ??
    (intent.scope.outcome === 'patch'
      ? '先确认改动基准、允许的范围和需要保留的行为。'
      : '先核对工程入口与具体失败位置。');
  return {
    goal,
    ...(brief ? { brief } : {}),
    ...(goalSource ? { goalSource } : {}),
    ...(limit ? { limit } : {}),
    ...(result ? { result } : {}),
    mode: 'static' as const,
    projectState,
    ...(trial
      ? {
          trial,
          directCases: [
            ...direct.cases.map((c) => c.id),
            ...(greenfield && topic === 'allocation' ? ['booking-restart'] : []),
          ],
        }
      : {}),
    snapshot,
    sources,
    observedAt: new Date().toISOString(),
    suggestions,
    checks,
    cases,
    gaps: [...gaps],
    next,
    intent,
    graph,
    plan,
  };
}

function briefMeaning(brief?: Brief) {
  return brief ? digest([brief.digest, brief.items]) : null;
}
export function compareAssessments(previous: Assessment, current: Assessment) {
  const now = new Map(current.graph.nodes.map((node) => [node.id, node]));
  const before = new Map(previous.graph.nodes.map((node) => [node.id, node]));
  const changed = previous.graph.nodes
    .filter((node) => node.digest !== now.get(node.id)?.digest)
    .map((n) => n.id);
  const added = current.graph.nodes.filter((node) => !before.has(node.id)).map((n) => n.id);
  const affected = new Set([...changed, ...added]);
  // A changed manifest can invalidate a class reference even when both
  // source files are unchanged. Include the original and current proof pins.
  const consumers = new Map<string, Set<string>>();
  const changedRelations = new Map<string, string>();
  for (const { graph } of [previous, current]) {
    const ids = new Map(graph.nodes.map((n) => [n.source + '/' + n.path, n.id]));
    for (const edge of graph.edges) {
      // A newly added duplicate can remove a previously unique link even
      // when neither of its original endpoints changed.
      const key = JSON.stringify([edge.from, edge.to, edge.kind, edge.via]);
      if (!changedRelations.delete(key)) changedRelations.set(key, edge.from);
      for (const pin of edge.evidence.slice(1)) {
        const id = ids.get(pin.source + '/' + pin.path);
        if (!id) continue;
        const uses = consumers.get(id) ?? new Set<string>();
        uses.add(edge.from);
        consumers.set(id, uses);
      }
    }
  }
  for (const id of changedRelations.values()) affected.add(id);
  for (const id of affected) {
    for (const consumer of consumers.get(id) ?? []) affected.add(consumer);
  }
  const partial = [previous, current].some(
    (item) => item.graph.partial || item.sources.some((s) => s.partial),
  );
  return {
    changed,
    added,
    affected: [...affected],
    partial,
    snapshotChanged: previous.snapshot !== current.snapshot,
    goalChanged:
      previous.goal !== current.goal ||
      previous.limit !== current.limit ||
      previous.result !== current.result ||
      previous.goalSource !== current.goalSource ||
      briefMeaning(previous.brief) !== briefMeaning(current.brief),
    execution: 'not-requested' as const,
  };
}
