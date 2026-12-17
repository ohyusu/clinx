import { posix } from 'node:path';
import { fileOutputLocations, requestedEntry } from './file-output.js';
import { resolveModule, program } from './static-program.js';
import { shouldTraceFileOutput } from './intent.js';
import { javaRelations } from './java.js';
import { localRequestReader } from './request-url.js';
import { digest, type SourceFile } from '../workspace.js';

export interface Pin {
  source: string;
  path: string;
  line: number;
  digest: string;
}
export type Relation = 'imports' | 'calls' | 'tests' | 'documents' | 'depends-on' | 'owned-by';
export interface Edge {
  from: string;
  to: string;
  kind: Relation;
  evidence: Pin[];
  basis: 'static';
  via: string;
}
type Role = 'test' | 'guide' | 'owner' | 'manifest' | 'source';
interface FileNode extends Pin {
  id: string;
  role: Role;
  signals: string[];
}
export interface CodeGraph {
  nodes: FileNode[];
  edges: Edge[];
  partial: boolean;
}
interface Point {
  construction?: number;
  conditional?: number | undefined;
  node: FileNode;
  line: number;
  key: string;
}
interface Ranked {
  node: FileNode;
  score: number;
  reason: string;
}
function role(path: string): Role {
  if (/(^|\/)CODEOWNERS$/.test(path)) return 'owner';
  if (/\.(md|rst)$/i.test(path)) return 'guide';
  if (
    /(^|\/)(__tests__|tests?|spec|testFixtures)\/|[._-](spec|test)\.|Tests?\.java$|^test_/i.test(
      path,
    )
  )
    return 'test';
  if (
    /(^|\/)(package\.json|pom\.xml|go\.mod|Cargo\.toml|.*\.gradle(?:\.kts)?|pyproject\.toml|Makefile)$/.test(
      path,
    )
  )
    return 'manifest';
  return 'source';
}
const ignoreWords = new Set([
  'the',
  'and',
  'or',
  'for',
  'that',
  'this',
  'with',
  'when',
  'why',
  'not',
  'only',
  'after',
  'please',
  'fix',
  'file',
  'where',
  'from',
  'have',
  'error',
  'return',
  'check',
  'more',
  'should',
  '问题',
  '功能',
  '修改',
  '用户',
  '实现',
  '错误',
  '功能',
  '页面',
  '需要',
  '不能',
  '一个',
  '如何',
  '什么',
  '出现',
  '工作',
  '代码',
  '增加',
  '显示',
  '正确',
]);
function tokens(goal: string) {
  const items = new Set<string>();
  for (const match of goal
    .toLowerCase()
    .matchAll(/[a-z_][a-z_0-9-]{2,63}|[\p{Script=Han}]{2,}/gu)) {
    const word = match[0];
    if (/^[a-z_]/.test(word)) items.add(word);
    else
      for (let i = 1; i < word.length && items.size < 48; i++) items.add(word.slice(i - 1, i + 1));
    if (items.size >= 48) break;
  }
  return [...items].filter((v) => !ignoreWords.has(v));
}
function pin(node: FileNode, line: number): Pin {
  return { source: node.source, path: node.path, line, digest: node.digest };
}
function points(map: Map<string, Point[]>, item: Point) {
  const values = map.get(item.key) ?? [];
  if (values.length < 16) values.push(item);
  map.set(item.key, values);
}
function route(value: string) {
  const path = value.split(/[?#$]/)[0]!.replace(/\/$/, '');
  return /^\/[a-zA-Z0-9_.:/{}-]{1,128}$/.test(path) && !/[a-zA-Z0-9]{28}/.test(path) ? path : '';
}
function referenceKey(source: string, path: string) {
  return source + '/' + path;
}
function buildReferenceTable(nodes: FileNode[]) {
  const refs = new Map<string, Point[]>();
  for (const node of nodes) {
    if (node.role === 'owner' || node.role === 'guide') continue;
    const exact = referenceKey(node.source, node.path);
    for (const key of new Set([exact, exact.replace(/\.[^./]+$/, '')]))
      points(refs, { node, line: 1, key });
  }
  return refs;
}
const maxEdges = 1800;
const maxNodes = 2400;
const maxPoints = 8000;
export function contextGraph(
  files: SourceFile[],
  goal: string,
  terms: string[],
  gaps: Set<string>,
  incomplete = false,
  instruction = goal,
  linksOnly = false,
) {
  const wanted = tokens(goal);
  const nodes: FileNode[] = [],
    edges: Edge[] = [];
  const rankings: Ranked[] = [];
  const producers = new Map<string, Point[]>(),
    symbols = new Map<string, Point[]>(),
    modules = new Map<string, Point[]>();
  const references: Point[] = [],
    requests: Point[] = [],
    descriptions: Point[] = [],
    deps: Point[] = [],
    owners: Point[] = [];
  const java: { node: FileNode; text: string }[] = [];
  const keys = new Set<string>();
  let partial = files.length > maxNodes;
  let remaining = 180000,
    count = 0;
  function reserve() {
    if (++count <= maxPoints) return true;
    partial = true;
    return false;
  }
  function add(bucket: Point[] | Map<string, Point[]>, item: Point) {
    if (!item.key || !reserve()) return;
    if (Array.isArray(bucket)) bucket.push(item);
    else if ((bucket.get(item.key)?.length ?? 0) >= 16) partial = true;
    else points(bucket, item);
  }
  function link(from: Point, to: Point, kind: Relation, via: string, proof: Point[] = []) {
    if (from.node === to.node) return;
    const key = JSON.stringify([from.node.id, to.node.id, kind, via]);
    if (keys.has(key)) return;
    if (edges.length >= maxEdges) {
      partial = true;
      return;
    }
    keys.add(key);
    edges.push({
      from: from.node.id,
      to: to.node.id,
      kind,
      via,
      basis: 'static',
      evidence: [
        pin(from.node, from.line),
        pin(to.node, to.line),
        ...proof.map((p) => pin(p.node, p.line)),
        ...(from.construction && from.construction !== from.line
          ? [pin(from.node, from.construction)]
          : []),
        ...(from.conditional ? [pin(from.node, from.conditional)] : []),
      ],
    });
  }
  for (const f of files.slice(0, maxNodes)) {
    const node: FileNode = {
      source: f.source,
      path: f.path,
      digest: f.digest,
      line: 1,
      role: role(f.path),
      id: digest(f.source + '/' + f.path).slice(0, 24),
      signals: [],
    };
    nodes.push(node);
    const direct =
      goal.includes(f.path) || (f.path.includes('/') && goal.includes(posix.basename(f.path)));
    let score = direct ? 100 : 0;
    let reason = direct ? '目标直接引用此路径。' : '';
    const tags = new Set<string>();
    let controller = '';
    const inspect = (raw: string, line: number) => {
      const text = raw.toLowerCase();
      const hits = wanted.filter((t) => text.includes(t));
      const related = terms.filter((t) => text.includes(t));
      const rank =
        hits.reduce((n, hit) => n + (hit.length > 2 ? 5 : 2), 0) + Math.min(related.length, 4) * 2;
      if (rank > score) {
        score = rank;
        node.line = line;
        reason = hits.length
          ? '目标中的路径、符号或词组与该位置相符。'
          : '该位置包含相应行为的工程线索。';
      }
    };
    inspect(f.path, 1);
    if (posix.basename(f.path) === 'package.json') {
      try {
        const manifest = JSON.parse(f.text);
        const valid = (v: unknown): v is string =>
          typeof v === 'string' && /^(@[a-z0-9_-]+\/)?[a-z0-9_.-]{1,100}$/i.test(v);
        if (valid(manifest.name)) add(modules, { node, line: 1, key: manifest.name });
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies']) {
          if (!manifest[field] || typeof manifest[field] !== 'object') continue;
          for (const key of Object.keys(manifest[field]))
            if (valid(key)) add(deps, { node, line: 1, key });
        }
      } catch {
        /* checkSuggestions reports malformed manifests */
      }
    }
    if (
      /(?:^|\/)(?:.*\.lock|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml)$/.test(f.path)
    )
      continue;
    const javaSource = f.path.endsWith('.java');
    if (javaSource || posix.basename(f.path) === 'pom.xml') java.push({ node, text: f.text });
    const localURL = /\.[cm]?[jt]sx?$/i.test(f.path) ? localRequestReader() : undefined;
    for (const [index, line] of f.text.split('\n', Math.max(0, remaining) + 1).entries()) {
      if (--remaining < 0) {
        partial = true;
        break;
      }
      if (line.length > 1600) partial = true;
      const raw = line.slice(0, 1600);
      const at = index + 1;
      const record = (key: string) => ({ key, line: at, node });
      inspect(raw, at);
      if (node.role === 'owner') {
        const root = raw.match(/^\/?([\w./-]+)\*?\s+@[\w./-]+/);
        if (root?.[1]) add(owners, record(root[1]));
        continue;
      }
      if (node.role === 'guide') {
        for (const m of raw.matchAll(/(?:^|\s|`)(\/[\w./-]{2,128})/g))
          add(descriptions, record(route(m[1]!)));
        continue;
      }
      const call = localURL?.(line, at);
      if (call) {
        tags.add('request');
        add(requests, {
          ...record(route(call.path)),
          construction: call.line,
          conditional: call.conditional,
        });
      }
      if (/^\s*(?:\/\/|#|\*)/.test(raw)) continue;
      if (/\b(?:@?RequestMapping)\s*\(/.test(raw)) {
        const prefix = raw.match(/RequestMapping\s*\(\s*["']([^"']+)["']/)?.[1];
        if (prefix) controller = route(prefix);
      }
      for (const m of raw.matchAll(
        /(?:\b(?:fetch|axios(?:\.(?:get|post|put|patch|delete))?|request)|\b(?:client|http|api)\.(?:get|post|put|delete))\s*\(\s*['"`](\/[^'"`\s]*)/gi,
      )) {
        tags.add('request');
        add(requests, record(route(m[1]!)));
      }
      for (const m of raw.matchAll(
        /(@(?:Get|Post|Put|Patch|Delete)Mapping|\b(?:app|router|server|bp)\.(?:get|post|put|delete|patch|route)|\b(?:createContext|HandleFunc))\s*\(\s*(?:value\s*=\s*)?['"](\/[^"'\s]*)/gi,
      )) {
        tags.add('route');
        add(producers, record(route((m[1]!.startsWith('@') ? controller : '') + m[2]!)));
      }
      for (const m of raw.matchAll(
        /(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)['"]([@\w./-]{1,160})['"]/g,
      )) {
        const entry = m[1]!;
        if (entry.startsWith('.')) add(references, record(entry));
        else add(deps, record(entry));
      }
      if (!javaSource) {
        for (const m of raw.matchAll(
          /\b(?:class|interface|function|def|func)\s+([A-Za-z_][\w$]{2,80})\b/g,
        ))
          add(symbols, record(m[1]!));
        for (const m of raw.matchAll(
          /\b(?:import\s+(?:static\s+)?(?:\w+\.)+|new\s+)([A-Z][\w$]{2,80})\b/g,
        ))
          add(references, record(m[1]!));
      }
      if (/\b(?:publish|emit|sendMessage|subscribe|KafkaListener|consume|enqueue)\b/.test(raw))
        tags.add('event');
      if (/\b(?:update|insert\s+into|save|persist|commit|upsert)\b/i.test(raw)) tags.add('write');
      if (/\b(?:isEligible|authorize|policy|permission|tenantId)\b/i.test(raw)) tags.add('policy');
    }
    node.signals = [...tags];
    if (score >= 4 && node.role !== 'owner') rankings.push({ node, score, reason });
  }
  const table = buildReferenceTable(nodes);
  const snapshots = new Map<string, Map<string, SourceFile>>();
  for (const file of files.slice(0, maxNodes)) {
    let snapshot = snapshots.get(file.source);
    if (!snapshot) {
      snapshot = new Map();
      snapshots.set(file.source, snapshot);
    }
    snapshot.set(file.path, file);
  }
  for (const ref of references) {
    const local = ref.key.startsWith('.');
    const normalized = posix.join(posix.dirname(ref.node.path), ref.key);
    const key = referenceKey(ref.node.source, normalized);
    const snapshot = snapshots.get(ref.node.source)!;
    let next = local
      ? (table.get(key) ?? table.get(key.replace(/\.m?js$/, '')) ?? table.get(key + '/index'))
      : symbols.get(ref.key);
    if (
      local &&
      program.test(ref.node.path) &&
      snapshot.has(posix.join(normalized, 'package.json'))
    ) {
      const destination = resolveModule(snapshot, normalized, /\.[cm]?tsx?$/.test(ref.node.path));
      next = destination ? table.get(referenceKey(ref.node.source, destination.path)) : undefined;
    }
    if (next?.length === 1)
      link(
        ref,
        next[0]!,
        ref.node.role === 'test' ? 'tests' : 'imports',
        local ? 'relative' : ref.key,
      );
    else if (next?.length) gaps.add('同名模块或符号有多个声明，需核对实际绑定。');
  }
  for (const dep of deps) {
    const matches = modules.get(dep.key);
    if (matches?.length === 1) link(dep, matches[0]!, 'depends-on', dep.key);
    else if (matches?.length) gaps.add('共享包同名，需核对制品解析结果。');
  }
  for (const req of [...requests, ...descriptions]) {
    const matches = producers.get(req.key) ?? [];
    for (const service of matches)
      link(req, service, req.node.role === 'guide' ? 'documents' : 'calls', req.key);
    if (matches.length > 1) gaps.add('路由存在多个候选服务，需要实际请求或运行标识来区分。');
    if (!matches.length && req.node.role === 'guide' && producers.size)
      gaps.add('说明中的路径未在当前服务声明中找到，先核对文档版本和真实请求。');
  }
  for (const owner of owners.slice(0, 100))
    for (const node of nodes) {
      if (node.source === owner.node.source && node.path.startsWith(owner.key))
        link({ node, key: '', line: 1 }, owner, 'owned-by', 'CODEOWNERS');
    }
  if (owners.length > 100) partial = true;
  if (java.length) {
    if (incomplete || partial) gaps.add('读取范围不完整，暂不推断 Java 类型和 Maven 依赖。');
    else
      javaRelations(java, gaps, reserve, (...args) => {
        if (!partial) link(...args);
      });
  }
  const linked = new Set(edges.filter((e) => e.kind === 'calls').flatMap((e) => [e.from, e.to]));
  for (const hit of rankings) {
    if (hit.node.role === 'guide') hit.score = Math.min(hit.score, hit.score === 100 ? 100 : 4);
    if (linked.has(hit.node.id)) hit.score += 5;
  }
  rankings.sort((a, b) => b.score - a.score || a.node.id.localeCompare(b.node.id));
  // An explicitly named endpoint with one consumer and one handler is a
  // better starting point than a third file sharing only a common symbol.
  const mentioned = new Set(
    Array.from(
      goal.matchAll(
        /(?:^|[\s"'`(（，：])(\/[a-zA-Z0-9_.:/{}-]{1,128})(?=$|[\s"'`)），。！？?；;])/gu,
      ),
      (m) => route(m[1]!),
    ),
  );
  const named = edges.filter((e) => e.kind === 'calls' && mentioned.has(e.via));
  const focus = !partial && named.length === 1 ? named[0] : undefined;
  const strongest = rankings[0];
  const contenders = strongest
    ? rankings.filter(
        (h) =>
          h.score === strongest.score &&
          posix.basename(h.node.path) === posix.basename(strongest.node.path),
      )
    : [];
  // A single client and its unique handler are complementary locations.
  // Keep abstaining when two versions of the same role may be in scope.
  const pair =
    contenders.length === 2 &&
    contenders.some(({ node }, index) => {
      const target = contenders[1 - index]!.node;
      return (
        node.signals.includes('request') &&
        !node.signals.includes('route') &&
        target.signals.includes('route') &&
        !target.signals.includes('request') &&
        edges.some(
          (e) =>
            e.kind === 'calls' &&
            e.from === node.id &&
            e.to === target.id &&
            producers.get(e.via)?.length === 1,
        )
      );
    });
  const ambiguous = !pair && new Set(contenders.map((h) => h.node.source)).size > 1;
  if (ambiguous) gaps.add('同名材料来自不同工程，请先确认目标版本。');
  const selected = ambiguous ? [] : rankings.slice(0, 3);
  const suggestions = selected.map(({ node, reason }) => ({ ...pin(node, node.line), reason }));
  if (focus && !ambiguous && producers.get(focus.via)?.length === 1) {
    const [sender, receiver, , conditional] = focus.evidence;
    const identified = new Set([focus.from, focus.to]);
    const related = rankings.find(
      ({ node }) =>
        !identified.has(node.id) &&
        (goal.includes(node.path) ||
          edges.some(
            (e) =>
              (identified.has(e.from) && e.to === node.id) ||
              (identified.has(e.to) && e.from === node.id),
          )),
    );
    suggestions.splice(
      0,
      suggestions.length,
      {
        ...(conditional ?? sender!),
        reason: conditional
          ? '此处按条件设置查询参数，请核对不同操作下实际发送的值。'
          : '目标中指定的路径与此处发起的请求相符。',
      },
      { ...receiver!, reason: '服务在此声明相同路径，请核对实际请求和加载版本。' },
    );
    const javaDependencies = edges.filter(
      (e) =>
        e.from === focus.to &&
        e.evidence[1]?.path.endsWith('.java') &&
        e.evidence[2]?.path.endsWith('pom.xml') &&
        (e.kind === 'depends-on' || e.kind === 'imports'),
    );
    if (javaDependencies.length === 1 && (!related || !goal.includes(related.node.path)))
      suggestions.push({
        ...javaDependencies[0]!.evidence[1]!,
        reason: '此处声明了服务引用的 Java 类型，跨模块依赖与清单匹配，请核对实际加载的制品。',
      });
    else if (related)
      suggestions.push({ ...pin(related.node, related.node.line), reason: related.reason });
  }
  // Prefer concrete script-to-file paths to document matches. Explicit file
  // or route references take precedence, even when several versions disagree.
  const requested = requestedEntry(instruction);
  let outputNext: string | undefined;
  if (
    (!ambiguous || requested.length) &&
    !mentioned.size &&
    (requested.length || !rankings.some((h) => h.score >= 100)) &&
    shouldTraceFileOutput(goal)
  ) {
    const ranked = fileOutputLocations(
      files,
      // The syntax pass reads original admitted bytes and has its own work
      // limit. A truncated line in the generic index is not a missing file.
      { nodes, edges, partial: nodes.length !== files.length || (incomplete && !linksOnly) },
      gaps,
      requested,
      linksOnly,
    );
    suggestions.splice(0, suggestions.length, ...ranked.items);
    outputNext = ranked.next;
  }
  if (!outputNext && !suggestions.length)
    gaps.add('缺少可区分的工程线索，请补充具体入口、错误标识或文件路径。');
  if (partial) gaps.add('静态关系图达到读取或分析上限，不能据此排除其他控制点。');
  const graph: CodeGraph = { nodes, edges, partial };
  return { graph, suggestions, outputNext };
}
