import type * as T from 'typescript';
import { createRequire } from 'node:module';
import { posix } from 'node:path';
import { exactJson } from '../exact-json.js';
import { ordinary, type SourceFile } from '../workspace.js';

// The scanner owns all I/O. Resolution is against one admitted snapshot only.
// In particular never use a project's tsconfig, loaders, package manager or FS.
const load = createRequire(import.meta.url);
export const program = /\.(?:[cm]?[jt]s|[jt]sx)$/;
export const programPath = /^(?:\.\/)?(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\/?$/;
export function resolveModule(files: Map<string, SourceFile>, path: string, tsSource = false) {
  const p = path.replace(/\/$/, '') || '.';
  if (p === '..' || p.startsWith('../') || posix.isAbsolute(p)) return;
  const get = (v: string) => files.get(posix.normalize(v));
  const direct = get(p);
  if (direct) return program.test(p) || p.endsWith('.json') ? direct : undefined;
  if (tsSource && /\.[cm]?js$/.test(p)) {
    const source = get(p.replace(/js$/, 'ts'));
    if (source) return source;
  }
  function implicit(base: string) {
    // A TS loader's extension preferences cannot be inferred in a mixed tree.
    const choices = (tsSource ? ['.js', '.ts', '.jsx', '.tsx', '.json'] : ['.js', '.json'])
      .map((ext) => get(base + ext))
      .filter(Boolean);
    return choices.length > 1 ? null : choices[0];
  }
  const extension = implicit(p);
  if (extension !== undefined) return extension ?? undefined;
  const sub = get(posix.join(p, 'package.json'));
  if (sub) {
    try {
      const pkg = exactJson(sub.text);
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return;
      if ('main' in pkg && pkg.main !== undefined) {
        if (typeof pkg.main !== 'string' || !programPath.test(pkg.main)) return;
        const target = posix.join(p, pkg.main);
        const file = get(target);
        if (file) return program.test(target) ? file : undefined;
        const match = implicit(target);
        if (match !== undefined) return match ?? undefined;
        return implicit(posix.join(target, 'index')) ?? undefined;
      }
    } catch {
      return;
    }
  }
  return implicit(posix.join(p, 'index')) ?? undefined;
}

export interface Site {
  file: SourceFile;
  line: number;
}
export interface Step extends Site {
  via?: number;
}
export interface IO extends Site {
  kind: 'read' | 'append' | 'overwrite';
  target: string | undefined;
  path: Step[];
  loop: boolean;
  owner: string;
  iteration?: Site & { sourceHint?: string };
}
export interface StaticTrace {
  io: IO[];
  replacements: { from: string; to: string; file: SourceFile; line: number }[];
  choices: Set<string>;
  missing: Set<string>;
  dynamic: Set<string>;
  multiple: boolean;
}
const builtin = /^(?:node:)?fs(?:\/promises)?$/;
const literal = /^\.{1,2}\/[-\w./ ]{1,250}$/;
const lineOf = (n: T.Node) =>
  n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1;
export function inspectProgram(files: Map<string, SourceFile>, entries: SourceFile[]) {
  const ts: typeof T = load('typescript');
  const trees = new Map<SourceFile, T.SourceFile>();
  const source = new Map<T.SourceFile, SourceFile>();
  const virtual = new Map<string, T.SourceFile>();
  const dependencies = new Map<T.SourceFile, Map<string, SourceFile>>();
  const exports = new Map<T.SourceFile, Map<string, T.Node>>();
  const unresolved = new Map<T.SourceFile, Set<string>>();
  let remaining = 512 * 1024,
    visits = 80000;
  function step(depth = 0) {
    if (--visits < 0 || depth > 160) throw Error('Static analysis limit');
  }
  const word = (node: T.Node | undefined) =>
    node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;
  function property(e: T.Expression) {
    if (ts.isPropertyAccessExpression(e)) return e.name.text;
    if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression))
      return e.argumentExpression.text;
    return;
  }
  const isRequire = (e: T.Expression) => ts.isIdentifier(e) && e.text === 'require';
  const loading = (e: T.Expression) => isRequire(e) || e.kind === ts.SyntaxKind.ImportKeyword;
  const specifier = (n: T.Node) => {
    if (ts.isImportDeclaration(n))
      return n.importClause?.isTypeOnly ? undefined : n.moduleSpecifier;
    if (ts.isExportDeclaration(n)) return n.isTypeOnly ? undefined : n.moduleSpecifier;
    if (ts.isCallExpression(n) && loading(n.expression)) return n.arguments[0];
    return;
  };
  function parse(file: SourceFile) {
    if (trees.has(file)) return;
    if (trees.size >= 96 || (remaining -= file.text.length) < 0) throw Error('Static input limit');
    const name = '/module' + trees.size + posix.extname(file.path);
    const tree = ts.createSourceFile(name, file.text, ts.ScriptTarget.Latest, true);
    trees.set(file, tree);
    source.set(tree, file);
    virtual.set(name, tree);
    const deps = new Map<string, SourceFile>();
    dependencies.set(tree, deps);
    const unknown = new Set<string>();
    unresolved.set(tree, unknown);
    const out = new Map<string, T.Node>();
    exports.set(tree, out);
    const define = (name: string | undefined, value: T.Node) => {
      if (!name) return;
      if (out.has(name)) throw Error('Ambiguous export');
      out.set(name, value);
    };
    for (const n of tree.statements) {
      if (ts.isExportAssignment(n)) define('default', n.expression);
      if (
        ts.isExportDeclaration(n) &&
        !n.isTypeOnly &&
        n.exportClause &&
        ts.isNamedExports(n.exportClause)
      )
        for (const item of n.exportClause.elements)
          if (!item.isTypeOnly) define(item.name.text, item);
      if (
        ts.canHaveModifiers(n) &&
        ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      ) {
        if (ts.isFunctionDeclaration(n))
          define(
            ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
              ? 'default'
              : n.name?.text,
            n,
          );
        if (ts.isVariableStatement(n))
          for (const d of n.declarationList.declarations) define(word(d.name), d);
      }
      if (
        !ts.isExpressionStatement(n) ||
        !ts.isBinaryExpression(n.expression) ||
        n.expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken
      )
        continue;
      const { left, right } = n.expression;
      const cjs = (e: T.Expression) =>
        ts.isPropertyAccessExpression(e) &&
        ts.isIdentifier(e.expression) &&
        e.expression.text === 'module' &&
        e.name.text === 'exports';
      if (cjs(left)) {
        define('default', right);
        if (ts.isObjectLiteralExpression(right) && !right.properties.some((p) => !word(p.name)))
          for (const prop of right.properties) if (prop.name) define(word(prop.name), prop);
      } else if (
        (ts.isElementAccessExpression(left) || ts.isPropertyAccessExpression(left)) &&
        (cjs(left.expression) ||
          (ts.isIdentifier(left.expression) && left.expression.text === 'exports'))
      )
        define(property(left), right);
    }
    function walk(n: T.Node, depth: number) {
      step(depth);
      const spec = specifier(n);
      if (spec && ts.isStringLiteralLike(spec) && /^[./]/.test(spec.text)) {
        const ref = spec.text;
        const target = posix.join(posix.dirname(file.path), ref);
        if (!literal.test(ref) || target === '..' || target.startsWith('../'))
          throw Error('Unresolved local path');
        const child = resolveModule(files, target, /\.[cm]?tsx?$/.test(file.path));
        const display = target.split('/').every((part) => ordinary(part, true))
          ? target
          : '受限路径';
        if (!child) unknown.add(file.path + ' 第 ' + lineOf(n) + ' 行引用的 ' + display);
        else if (program.test(child.path)) deps.set(ref, child);
      }
      ts.forEachChild(n, (c) => walk(c, depth + 1));
    }
    walk(tree, 0);
    for (const child of deps.values()) parse(child);
  }
  for (const file of entries) parse(file);
  // Use the compiler's lexical bindings for shadowing and destructuring.
  // Do not let it perform external module, type or library discovery.
  const compiler = ts.createProgram(
    [...virtual.keys()],
    {
      noLib: true,
      noResolve: true,
      noEmit: true,
      allowJs: true,
      types: [],
      target: ts.ScriptTarget.Latest,
      module: ts.ModuleKind.ESNext,
      moduleDetection: ts.ModuleDetectionKind.Force,
    },
    {
      getSourceFile: (name) => virtual.get(name),
      getDefaultLibFileName: () => '',
      getCurrentDirectory: () => '/',
      getDirectories: () => [],
      directoryExists: () => false,
      getCanonicalFileName: (p) => p,
      useCaseSensitiveFileNames: () => true,
      writeFile: () => {
        throw Error('Read only');
      },
      fileExists: (name) => virtual.has(name),
      readFile: (name) => virtual.get(name)?.text,
      getNewLine: () => '\n',
    },
  );
  if (compiler.getSyntacticDiagnostics().length) throw Error('Cannot parse script');
  const checker = compiler.getTypeChecker();
  const dependency = (n: T.Node, ref: string) => {
    const child = dependencies.get(n.getSourceFile())?.get(ref);
    return child && trees.get(child);
  };
  return function trace(entry: SourceFile): StaticTrace {
    const result: StaticTrace = {
      io: [],
      replacements: [],
      choices: new Set(),
      dynamic: new Set(),
      missing: new Set(),
      multiple: false,
    };
    const visited = new Set<T.Node>();
    const sideEffectOnly = new Set<T.SourceFile>();
    const called = new Set<T.SourceFile>();
    // A selector's name can resolve a branch. Never include its value,
    // an environment dump, or a secret-like identifier in the report.
    function selector(arg: T.Node | undefined): string {
      if (!arg) return '';
      if (ts.isParenthesizedExpression(arg)) return selector(arg.expression);
      if (ts.isBinaryExpression(arg)) return selector(arg.left) || selector(arg.right);
      if (
        ts.isElementAccessExpression(arg) &&
        ts.isPropertyAccessExpression(arg.expression) &&
        ts.isIdentifier(arg.expression.expression) &&
        arg.expression.expression.text === 'process' &&
        arg.expression.name.text === 'argv' &&
        ts.isNumericLiteral(arg.argumentExpression)
      )
        return '（由参数位置 ' + arg.argumentExpression.text + ' 决定）';
      if (
        ts.isPropertyAccessExpression(arg) &&
        ts.isPropertyAccessExpression(arg.expression) &&
        ts.isIdentifier(arg.expression.expression) &&
        arg.expression.expression.text === 'process' &&
        arg.expression.name.text === 'env' &&
        /^[A-Z][A-Z0-9_]{0,48}$/.test(arg.name.text) &&
        !/SECRET|TOKEN|PASSWORD|KEY|CREDENTIAL|AUTH|ACCESS/.test(arg.name.text)
      )
        return '（由 ' + arg.name.text + ' 决定）';
      return '';
    }
    const branch = (node: T.Node) => {
      const detail = selector(ts.isCallExpression(node) ? node.arguments[0] : undefined);
      result.dynamic.add(
        source.get(node.getSourceFile())!.path + ' 第 ' + lineOf(node) + ' 行' + detail,
      );
    };
    type Value = { node: T.Node; via?: number } | { fs: string } | { text: string };
    function follow(n: T.Node | undefined, props: string[] = [], depth = 0): Value | undefined {
      if (!n || depth > 28) return;
      step();
      const next = (v: T.Node | undefined, path = props) => follow(v, path, depth + 1);
      function imported(name: string, path: string[]): Value | undefined {
        if (
          ts.isCallExpression(n!) &&
          isRequire(n!.expression) &&
          checker.getSymbolAtLocation(n!.expression)?.valueDeclaration
        )
          return;
        if (builtin.test(name))
          return { fs: path.filter((x) => x !== 'default' && x !== 'promises').join('.') };
        const child = dependency(n!, name);
        if (!child) return;
        const [symbol = 'default', ...tail] = path;
        const dest = exports.get(child)!.get(symbol);
        const v = next(dest, tail);
        if (v && 'node' in v) return { ...v, via: lineOf(n!) };
        return v;
      }
      if (ts.isIdentifier(n)) {
        const sym = checker.getSymbolAtLocation(n);
        const decl = sym?.valueDeclaration ?? sym?.declarations?.[0];
        return next(decl);
      }
      if (ts.isStringLiteralLike(n) && !props.length) return { text: n.text };
      if (
        !props.length &&
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.PlusToken
      ) {
        const a = next(n.left),
          b = next(n.right);
        if (a && b && 'text' in a && 'text' in b && a.text.length + b.text.length <= 1024)
          return { text: a.text + b.text };
        return;
      }
      if (ts.isElementAccessExpression(n) || ts.isPropertyAccessExpression(n)) {
        const key = property(n);
        if (key === undefined && ts.isElementAccessExpression(n)) {
          const detail = selector(n.argumentExpression);
          if (detail) {
            result.multiple = true;
            result.choices.add(
              source.get(n.getSourceFile())!.path + ' 第 ' + lineOf(n) + ' 行' + detail,
            );
          }
        }
        return key === undefined ? undefined : next(n.expression, [key, ...props]);
      }
      if (
        ts.isParenthesizedExpression(n) ||
        ts.isAwaitExpression(n) ||
        ts.isNonNullExpression(n) ||
        ts.isAsExpression(n)
      )
        return next(n.expression);
      if (ts.isVariableDeclaration(n)) {
        if (!ts.isVariableDeclarationList(n.parent) || !(n.parent.flags & ts.NodeFlags.Const))
          return;
        return next(n.initializer);
      }
      if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
        const key = word(n.propertyName ?? n.name);
        return key ? next(n.parent.parent, [key, ...props]) : undefined;
      }
      if (ts.isImportSpecifier(n) || ts.isNamespaceImport(n) || ts.isImportClause(n)) {
        const clause = ts.isImportSpecifier(n)
          ? n.parent.parent
          : ts.isNamespaceImport(n)
            ? n.parent
            : n;
        if (
          !ts.isImportClause(clause) ||
          clause.isTypeOnly ||
          !ts.isImportDeclaration(clause.parent)
        )
          return;
        const spec = clause.parent.moduleSpecifier;
        if (!ts.isStringLiteralLike(spec)) return;
        const key = ts.isImportSpecifier(n)
          ? (n.propertyName ?? n.name).text
          : ts.isImportClause(n)
            ? 'default'
            : undefined;
        return imported(spec.text, key ? [key, ...props] : props);
      }
      if (ts.isExportSpecifier(n)) {
        const name = n.propertyName ?? n.name;
        const ref = n.parent.parent.moduleSpecifier;
        return ref && ts.isStringLiteralLike(ref)
          ? imported(ref.text, [name.text, ...props])
          : next(checker.getExportSpecifierLocalTargetSymbol(n)?.valueDeclaration);
      }
      if (ts.isShorthandPropertyAssignment(n))
        return next(checker.getShorthandAssignmentValueSymbol(n)?.valueDeclaration);
      if (ts.isPropertyAssignment(n)) return next(n.initializer);
      if (ts.isObjectLiteralExpression(n) && props.length) {
        if (n.properties.some((p) => !word(p.name))) return;
        const matches = n.properties.filter((p) => word(p.name) === props[0]);
        if (matches.length === 1) return next(matches[0], props.slice(1));
        return;
      }
      if (ts.isCallExpression(n) && loading(n.expression)) {
        const spec = n.arguments[0];
        if (spec && ts.isStringLiteralLike(spec)) return imported(spec.text, props);
        branch(n);
        return;
      }
      // A factory may return the row function, or an object with its
      // progress methods. Resolve only one unconditional returned value.
      if (ts.isCallExpression(n)) {
        const factory = next(n.expression, []);
        if (!factory || !('node' in factory)) return;
        const fn = factory.node;
        if (
          !ts.isFunctionDeclaration(fn) &&
          !ts.isFunctionExpression(fn) &&
          !ts.isArrowFunction(fn)
        )
          return;
        if (!fn.body || fn.asteriskToken) return;
        let value: T.Node | undefined = fn.body;
        if (ts.isBlock(fn.body)) {
          const last = fn.body.statements.at(-1);
          if (!last || !ts.isReturnStatement(last)) return;
          let competing = false;
          function other(child: T.Node) {
            step();
            if (child === last || ts.isFunctionLike(child)) return;
            if (ts.isReturnStatement(child)) competing = true;
            ts.forEachChild(child, other);
          }
          other(fn.body);
          if (competing) {
            result.multiple = true;
            return;
          }
          value = last.expression;
        }
        const resolved = next(value);
        return resolved && 'node' in resolved && factory.via
          ? { ...resolved, via: factory.via }
          : resolved;
      }
      if (ts.isConditionalExpression(n)) {
        // Conditional data (for example, previously saved rows or an empty
        // string) is not itself a choice of export handler.
        const selectable = (e: T.Expression) =>
          ts.isIdentifier(e) ||
          ts.isPropertyAccessExpression(e) ||
          ts.isArrowFunction(e) ||
          ts.isFunctionExpression(e) ||
          (ts.isCallExpression(e) && loading(e.expression));
        if (!selectable(n.whenTrue) || !selectable(n.whenFalse)) return;
        const point =
          source.get(n.getSourceFile())!.path + ' 第 ' + lineOf(n) + ' 行' + selector(n.condition);
        result.choices.add(point);
        result.multiple = true;
        return;
      }
      if (
        (ts.isArrowFunction(n) ||
          ts.isFunctionDeclaration(n) ||
          ts.isMethodDeclaration(n) ||
          ts.isFunctionExpression(n)) &&
        !props.length
      )
        return { node: n };
      return;
    }
    function text(n: T.Node | undefined) {
      const value = follow(n);
      return value && 'text' in value ? value.text : undefined;
    }
    function fsCall(n: T.Node | undefined) {
      if (!n || !ts.isCallExpression(n)) return;
      const v = follow(n.expression);
      return v && 'fs' in v ? v.fs : undefined;
    }
    function open(n: T.Node | undefined) {
      if (!n || !ts.isIdentifier(n)) return;
      const d = checker.getSymbolAtLocation(n)?.valueDeclaration;
      if (
        !d ||
        !ts.isVariableDeclaration(d) ||
        !ts.isVariableDeclarationList(d.parent) ||
        !(d.parent.flags & ts.NodeFlags.Const)
      )
        return;
      const init = d.initializer;
      const call = init && ts.isAwaitExpression(init) ? init.expression : init;
      if (
        call &&
        ts.isCallExpression(call) &&
        /^open(?:Sync)?$/.test(fsCall(call) ?? '') &&
        /^a(?:x|\+|x\+)?$/.test(text(call.arguments[1]) ?? '')
      )
        return call.arguments[0];
      return;
    }
    type Iteration = IO['iteration'];
    function startingAt(file: SourceFile, loop: T.ForOfStatement): NonNullable<Iteration> {
      const label = { file, line: lineOf(loop) };
      const values = loop.expression;
      if (!ts.isCallExpression(values) || property(values.expression) !== 'slice') return label;
      const start = values.arguments[0];
      if (!start) return label;
      let expression: T.Expression = start;
      let line = lineOf(start);
      if (ts.isIdentifier(start)) {
        const d = checker.getSymbolAtLocation(start)?.valueDeclaration;
        if (
          !d ||
          !ts.isVariableDeclaration(d) ||
          !d.initializer ||
          d.getSourceFile() !== start.getSourceFile() ||
          !ts.isVariableDeclarationList(d.parent) ||
          !(d.parent.flags & ts.NodeFlags.Const)
        )
          return label;
        expression = d.initializer;
        line = lineOf(d);
      }
      if (
        ts.isCallExpression(expression) &&
        ts.isIdentifier(expression.expression) &&
        ['Number', 'parseInt'].includes(expression.expression.text) &&
        expression.arguments[0]
      )
        expression = expression.arguments[0];
      const sourceHint = selector(expression);
      return sourceHint ? { file, line, sourceHint } : label;
    }
    function visit(root: T.Node, path: Step[], loop: boolean, origin?: Iteration) {
      if (visited.has(root)) return;
      visited.add(root);
      const file = source.get(root.getSourceFile())!;
      if (!ts.isSourceFile(root)) called.add(root.getSourceFile());
      const owner = ts.isSourceFile(root)
        ? ''
        : (word((root as T.FunctionLikeDeclaration).name) ?? '');
      let iteration = origin;
      function invoke(callee: T.Expression, call: T.CallExpression, inLoop: boolean) {
        const target = follow(callee);
        if (!target || !('node' in target)) return;
        const dest = source.get(target.node.getSourceFile())!;
        const chain =
          dest === file
            ? path
            : [...path, { file, line: lineOf(call), ...(target.via ? { via: target.via } : {}) }];
        visit(target.node, chain, inLoop, iteration);
      }
      function walk(n: T.Node, inLoop: boolean) {
        step();
        if (n !== root && ts.isFunctionLike(n)) return;
        if (ts.isIfStatement(n) || ts.isConditionalExpression(n)) {
          const cond = ts.isIfStatement(n) ? n.expression : n.condition;
          if (cond.kind === ts.SyntaxKind.FalseKeyword || cond.kind === ts.SyntaxKind.TrueKeyword) {
            const yes = cond.kind === ts.SyntaxKind.TrueKeyword;
            const reachable = ts.isIfStatement(n)
              ? yes
                ? n.thenStatement
                : n.elseStatement
              : yes
                ? n.whenTrue
                : n.whenFalse;
            if (reachable) walk(reachable, inLoop);
            return;
          }
        }
        if (ts.isBlock(n)) {
          for (const statement of n.statements) {
            walk(statement, inLoop);
            if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break;
          }
          return;
        }
        if (ts.isSourceFile(n)) {
          for (const missing of unresolved.get(n)!) result.missing.add(missing);
        }
        const spec = specifier(n);
        if (spec && ts.isStringLiteralLike(spec)) {
          const dest = dependency(n, spec.text);
          if (dest) {
            if (
              (ts.isImportDeclaration(n) && !n.importClause) ||
              (ts.isCallExpression(n) && ts.isExpressionStatement(n.parent))
            )
              sideEffectOnly.add(dest);
            visit(dest, [...path, { file, line: lineOf(n) }], false);
          }
        } else if (ts.isCallExpression(n) && loading(n.expression)) branch(n);
        if (ts.isCallExpression(n)) {
          const method = fsCall(n);
          const arg = n.arguments[0];
          const put = (kind: IO['kind'], where: T.Node | undefined) => {
            result.io.push({
              file,
              kind,
              target: text(where),
              line: lineOf(n),
              path,
              loop: inLoop,
              ...(iteration ? { iteration } : {}),
              owner,
            });
          };
          if (method === 'rename' || method === 'renameSync') {
            const from = text(arg),
              to = text(n.arguments[1]);
            if (from && to && from !== to)
              result.replacements.push({ from, to, file, line: lineOf(n) });
          } else if (method === 'readFile' || method === 'readFileSync') put('read', arg);
          else if (method === 'writeFile' || method === 'writeFileSync') {
            const opt = n.arguments[2];
            const flag =
              opt && ts.isObjectLiteralExpression(opt)
                ? opt.properties.find((p) => word(p.name) === 'flag')
                : undefined;
            put(text(flag)?.startsWith('a') ? 'append' : 'overwrite', arg);
          } else if (
            method === 'appendFile' ||
            method === 'appendFileSync' ||
            method === 'createWriteStream'
          )
            put('append', arg);
          else {
            const member = property(n.expression);
            const descriptor =
              method === 'writeSync' || method === 'write'
                ? open(arg)
                : member === 'write' && ts.isPropertyAccessExpression(n.expression)
                  ? open(n.expression.expression)
                  : undefined;
            if (descriptor) put('append', descriptor);
            else if (!method && !loading(n.expression)) {
              invoke(n.expression, n, inLoop);
              if (member && ['forEach', 'map', 'flatMap', 'reduce'].includes(member) && arg)
                invoke(arg, n, true);
            }
          }
        }
        if (ts.isForOfStatement(n)) {
          const outer = iteration;
          iteration = startingAt(file, n);
          walk(n.expression, inLoop);
          walk(n.statement, true);
          iteration = outer;
          return;
        }
        const nested =
          inLoop || ts.isForStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n);
        ts.forEachChild(n, (c) => walk(c, nested));
      }
      walk(root, loop);
    }
    visit(trees.get(entry)!, [], false);
    // A side-effect import does not establish a call to an exported
    // function. Avoid attributing a different initializer's lone write.
    if (
      [...sideEffectOnly].some((tree) => exports.get(tree)!.size && !called.has(tree)) &&
      !result.io.some((io) => io.loop || io.kind === 'read')
    )
      result.multiple = true;
    return result;
  };
}
