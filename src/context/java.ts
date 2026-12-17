import { posix } from 'node:path';
import type { CodeGraph, Relation } from './graph.js';
import { readPom } from './maven.js';

type Node = CodeGraph['nodes'][number];
type Point = { node: Node; line: number; key: string };
type Link = (from: Point, to: Point, kind: Relation, via: string, proof?: Point[]) => void;
type Unit = { node: Node; text: string };
const ambiguous = 'Java 同名类型或模块归属不明确，请核对包名与实际类路径。';

// Keep line positions but exclude comments, quoted values and text blocks.
// Java Unicode escapes are expanded before tokenization. Abstain on those.
function code(text: string) {
  if (/\\u+[a-fA-F0-9]{4}/.test(text)) return;
  const token =
    /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""(?:\\[\s\S]|[^"\\]|"(?!""))*"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*|["']/g;
  let invalid = false;
  const clean = text.replace(token, (s) => {
    if (s.length === 1 || s === '/*') invalid = true;
    return s.replace(/[^\n]/g, ' ');
  });
  if (!invalid) return clean;
}

type JavaFile = {
  node: Node;
  owner?: Node;
  pkg: string;
  declaration?: Point;
  imports: Map<string, Point>;
  uses: Point[];
};
function javaFile(
  file: Unit,
  owner: Node | undefined,
  reserve: () => boolean,
): JavaFile | undefined {
  const clean = code(file.text);
  if (clean === undefined) return;
  const { node } = file;
  const name = posix.basename(node.path, '.java');
  const parsed: JavaFile = {
    node,
    ...(owner ? { owner } : {}),
    pkg: '',
    imports: new Map(),
    uses: [],
  };
  let depth = 0,
    wildcard = false;
  const shadowed = new Set<string>();
  for (const [index, raw] of clean.split('\n').entries()) {
    const line = index + 1;
    const point = (key: string) => ({ node, key, line });
    for (const m of raw.matchAll(
      /\bpackage\s+([\w.]+)\s*;|\bimport\s+(static\s+)?([\w.]+(?:\*)?)\s*;|\b(?:class|interface|record|enum)\s+([A-Z][\w$]*)|[{}]/g,
    )) {
      if (m[0] === '{') depth++;
      else if (m[0] === '}') {
        if (--depth < 0) return;
      } else if (m[1]) {
        if (depth || parsed.pkg) return;
        parsed.pkg = m[1];
      } else if (m[3]) {
        if (depth) return;
        if (m[2]) continue;
        if (m[3].endsWith('.*')) {
          wildcard = true;
          continue;
        }
        const simple = m[3].split('.').at(-1)!;
        if (parsed.imports.has(simple) || !reserve()) return;
        parsed.imports.set(simple, point(m[3]));
      } else if (m[4]) {
        if (!depth && m[4] === name) {
          if (parsed.declaration || !reserve()) return;
          parsed.declaration = point(name);
        } else shadowed.add(m[4]);
      }
    }
    // A capitalized local variable can look like a type receiver.
    for (const m of raw.matchAll(/[\w$>\]]\s+([A-Z][\w$]*)\s*(?:=|[,;)])/g)) shadowed.add(m[1]!);
    for (const m of raw.matchAll(
      /\bnew\s+([A-Z][\w$]*)\s*\(|(?<![.\w$])([A-Z][\w$]*)\s*\.\s*[A-Za-z_$][\w$]*\s*\(/g,
    )) {
      if (!reserve()) return;
      parsed.uses.push(point((m[1] ?? m[2])!));
    }
  }
  if (depth) return;
  parsed.uses =
    !parsed.pkg || wildcard
      ? []
      : parsed.uses.filter(
          (p) => p.key !== name && !shadowed.has(p.key) && !parsed.imports.has(p.key),
        );
  return parsed;
}

export function javaRelations(
  files: Unit[],
  gaps: Set<string>,
  reserve: () => boolean,
  link: Link,
) {
  const folders = new Map<string, Node>();
  const modules = new Map<string, Point | null>();
  const versions = new Set<string>();
  const dependencies: Point[] = [];
  const bindings = new Map<string, Point[]>();
  for (const { node, text } of files) {
    if (!node.path.endsWith('pom.xml')) continue;
    folders.set(node.source + '/' + posix.dirname(node.path), node);
    const pom = readPom(text, gaps);
    if (!pom) {
      gaps.add('Maven 清单结构或项目坐标不明确，需人工核对模块归属。');
      continue;
    }
    if (pom.module) {
      if (!reserve()) return;
      const { key } = pom.module;
      versions.add(key.slice(0, key.lastIndexOf(':')));
      if (modules.has(key)) gaps.add('多个 Maven 模块声明相同坐标，需核对实际制品。');
      modules.set(key, modules.has(key) ? null : { node, ...pom.module });
    }
    for (const dep of pom.dependencies) {
      if (!reserve()) return;
      dependencies.push({ node, ...dep });
    }
  }
  const classes = new Map<string, Point | null>();
  const units: JavaFile[] = [];
  const owners = new Map<Node, Node>();
  for (const file of files) {
    const { node } = file;
    if (!node.path.endsWith('.java')) continue;
    let dir = posix.dirname(node.path),
      owner: Node | undefined;
    while (true) {
      owner = folders.get(node.source + '/' + dir);
      if (owner || dir === '.') break;
      dir = posix.dirname(dir);
    }
    if (owner) owners.set(node, owner);
    const unit = javaFile(file, owner, reserve);
    if (!unit) {
      gaps.add('Java 文件包含未解析的语法，需人工核对类型引用。');
      continue;
    }
    units.push(unit);
    if (unit.declaration && node.role !== 'test') {
      const key = unit.pkg ? unit.pkg + '.' + unit.declaration.key : unit.declaration.key;
      classes.set(key, classes.has(key) ? null : unit.declaration);
    }
  }
  for (const dep of dependencies) {
    const target = modules.get(dep.key);
    if (target === undefined && versions.has(dep.key.slice(0, dep.key.lastIndexOf(':'))))
      gaps.add('Maven 直接依赖与本地同名模块的版本不符，请核对实际解析结果。');
    if (!target || dep.node === target.node) continue;
    link(dep, target, 'depends-on', dep.key);
    bindings.set(dep.node.id + '/' + target.node.id, [dep, target]);
  }
  for (const unit of units) {
    const connect = (p: Point, key: string, kind: Relation) => {
      let target = classes.get(key);
      // Preserve the legacy simple-name clue for isolated, package-less fragments.
      if (target === undefined && !unit.pkg && !unit.owner && kind === 'imports')
        target = classes.get(key.split('.').at(-1)!);
      if (target === undefined || target?.node === unit.node) return;
      if (!target) {
        gaps.add(ambiguous);
        return;
      }
      const owner = owners.get(target.node);
      let proof: Point[] | undefined;
      if (unit.owner !== owner) {
        if (unit.owner && owner) proof = bindings.get(unit.owner.id + '/' + owner.id);
        if (!proof) {
          gaps.add('Java 类型跨模块但未匹配唯一的 Maven 直接依赖版本，请核对实际解析结果。');
          return;
        }
      } else if (!owner && unit.node.source !== target.node.source && kind !== 'imports') {
        gaps.add(ambiguous);
        return;
      }
      link(p, target, unit.node.role === 'test' ? 'tests' : kind, key, proof);
    };
    for (const ref of unit.imports.values()) connect(ref, ref.key, 'imports');
    for (const ref of unit.uses) connect(ref, unit.pkg + '.' + ref.key, 'depends-on');
  }
}
