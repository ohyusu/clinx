import { posix } from 'node:path';
import { exactJson } from '../exact-json.js';
import type { SourceFile } from '../workspace.js';
import type { CodeGraph, Pin } from './graph.js';
import {
  inspectProgram,
  program,
  programPath,
  resolveModule,
  type IO,
  type Site,
  type StaticTrace,
} from './static-program.js';

type Located = Pin & { reason: string };
type Entry = { file: SourceFile; origin: string; dedicated: boolean };
type Request = { kind: 'node' | 'script' | 'unknown'; name: string };
const channel = /(?:^|[-.:_])(?:export|download|extract|csv|xlsx|dump|report)(?:$|[-.:_])/i;
const unsafe = '导出入口包含动态路径、复合命令或未确认的依赖。请核对实际运行入口，未执行脚本。';
const missing = '缺少可追踪的导出调用方。请提供实际导出命令，才能关联写入和进度保存位置。';
const multiple = '有多个可能的导出入口或写入位置，请核对实际任务、文件及续传进度，暂不选择。';
const noProgress = '未能单独识别进度保存位置。请核对中断后从哪条记录继续。';
const state = /checkpoint|progress|watermark|offset|cursor|resume|position|断点|进度/i;
const invocation =
  /^(?:node|tsx|ts-node)[ \t]+(?:(?:--enable-source-maps|--no-warnings|--experimental-strip-types)[ \t]+)*(['"]?)([.\w/-]{1,260})\1(?=$|[\s,，。；;、：:!?！？)）\x60])/;
const run =
  /^(?:npm|pnpm|yarn)[ \t]+run(?:-script)?[ \t]+(["']?)([\w][\w:.-]{0,79})\1(?=$|[\s,，。；;、：:!?！？)）\x60])/;
const valid = (s: string) => s === '.' || s === './' || programPath.test(s);

// A command mentioned in user text only identifies a possible entry. If two
// commands were quoted, the caller must disambiguate before we prefer either.
export function requestedEntry(goal: string): Request[] {
  const all = new Map<string, Request>();
  for (const m of goal.matchAll(
    /(?:^|[^\w./-])((?:node|tsx|ts-node|(?:npm|pnpm|yarn)[ \t]+run(?:-script)?)[ \t]+)/g,
  )) {
    const part = goal.slice(m.index! + m[0].length - m[1]!.length);
    const name = run.exec(part)?.[2];
    const file = invocation.exec(part)?.[2];
    if (name) all.set('script:' + name, { kind: 'script', name });
    else if (file && valid(file)) {
      const path = posix.normalize(file);
      all.set('node:' + path, { kind: 'node', name: path });
    } else all.set('?', { kind: 'unknown', name: '' });
  }
  if (/(?:^|[\s\x60，。])(?:npm|pnpm|yarn)\s+--(?:prefix|cwd|workspace)\b/.test(goal))
    return [{ kind: 'unknown', name: '' }];
  if (
    all.size &&
    /(?:^|[\s\x60;，。])(?:cd|pushd)\s+|&&|\|\||[|><]|--(?:prefix|cwd|workspace)\b/.test(goal)
  )
    return [{ kind: 'unknown', name: '' }];
  return [...all.values()];
}
function entriesFor(files: Map<string, SourceFile>, request?: Request): Entry[] | undefined {
  const results: Entry[] = [];
  if (request?.kind === 'unknown') return;
  if (request?.kind === 'node') {
    const file = resolveModule(files, request.name);
    if (file && program.test(file.path))
      results.push({
        file,
        origin: '以原话中给出的 ' + file.path + ' 为静态入口。',
        dedicated: true,
      });
    return results;
  }
  let pending = false;
  for (const manifest of files.values()) {
    if (posix.basename(manifest.path) !== 'package.json') continue;
    const pkg = exactJson(manifest.text);
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return;
    if (!('scripts' in pkg)) continue;
    if (!pkg.scripts || typeof pkg.scripts !== 'object' || Array.isArray(pkg.scripts)) return;
    for (const [name, body] of Object.entries(pkg.scripts)) {
      if (request && name !== request.name) continue;
      if (/^(?:(?:pre|post)?(?:install|uninstall|prepare|pack|publish)|prepublishOnly)$/.test(name))
        continue;
      if (!request && /^(?:(?:pre|post)?test|lint|typecheck|check|format)(?:$|:)/.test(name))
        continue;
      if (typeof body !== 'string' || !/^[-a-z0-9.:_]{1,80}$/i.test(name)) return;
      const raw = body.trim(),
        match = invocation.exec(raw);
      const dedicated = !!request || channel.test(name);
      const target = match?.[2];
      const file =
        target && valid(target) && /^(?:[ \t]+[-\w.]+)*$/.test(raw.slice(match[0].length))
          ? resolveModule(
              files,
              posix.join(posix.dirname(manifest.path), target),
              !raw.startsWith('node'),
            )
          : undefined;
      if (!file || !program.test(file.path)) {
        if (dedicated) return;
        pending ||= /^(?:node|tsx|ts-node)\s/.test(raw) && !/^node +--test(?: |$)/.test(raw);
        continue;
      }
      if (results.length >= 16) return;
      results.push({
        file,
        dedicated,
        origin:
          (request ? '按原话指定的脚本，' : '') +
          '沿 ' +
          manifest.path +
          ' 的 ' +
          name +
          ' 脚本，从 ' +
          file.path +
          ' 静态追踪。',
      });
    }
  }
  if (pending && !results.some((r) => r.dedicated)) return;
  return results;
}
function hint(site: Site, reason: string): Located {
  const {
    file: { source, path, digest },
    line,
  } = site;
  return { source, path, digest, line, reason };
}
function common(a: IO, b?: IO) {
  if (a.file === b?.file) return;
  const route = [...a.path, a];
  const owners = b && new Set([...b.path, b].map((v) => v.file));
  return route.reverse().find((step) => step.file !== a.file && (!owners || owners.has(step.file)));
}
function locations(entry: Entry, trace: StaticTrace, links: boolean) {
  const reasons = new Set<string>(),
    items: Located[] = [];
  const reads = new Set(
    trace.io.filter((io) => io.kind === 'read' && io.target).map((io) => io.target),
  );
  const written = trace.io.filter((io) => io.kind !== 'read');
  // A durable progress step may write a temporary file and replace
  // the very file read on resume. A temporary suffix by itself is weak.
  const replaces = new Map<IO, number>();
  for (const point of written) {
    if (point.kind !== 'overwrite' || !point.loop || !point.target) continue;
    const moves = trace.replacements.filter(
      (r) => r.file === point.file && r.from === point.target && r.line >= point.line,
    );
    if (moves.length === 1 && reads.has(moves[0]!.to)) replaces.set(point, moves[0]!.line);
  }
  const checkpoints = written.filter(
    (io) =>
      io.kind === 'overwrite' &&
      (replaces.has(io) ||
        (io.loop && io.target && reads.has(io.target)) ||
        state.test(posix.basename(io.file.path)) ||
        state.test(io.owner) ||
        state.test(io.target ?? '')),
  );
  const checkpoint = checkpoints.length === 1 ? checkpoints[0] : undefined;
  const writes = written.filter((io) => !checkpoints.includes(io));
  const inner = checkpoint ? writes.filter((io) => io.loop && checkpoint.loop) : [];
  const scoped = inner.length ? inner : writes;
  const ambiguous = trace.multiple || checkpoints.length > 1 || scoped.length > 1;
  const choice = [...trace.choices][0];
  if (links)
    reasons.add('读取时已跳过链接。请核对依赖在本次运行中的实际归属，只保留当前目录内的进度线索。');
  if (choice)
    reasons.add(choice + ' 有多个运行分支。请确认本次实际选择的渠道或模块，无需提供配置值。');
  else if (ambiguous) reasons.add(multiple);
  for (const detail of [...trace.missing].slice(0, 2))
    reasons.add(detail + ' 未在可读范围内解析。请核对该依赖和运行时版本。');
  for (const detail of [...trace.dynamic].slice(0, 2))
    reasons.add(detail + ' 动态加载模块，请核对本次运行参数与实际加载的实现。');
  const incomplete =
    links || trace.dynamic.size > 0 || [...trace.missing].some((v) => !v.endsWith('.json'));
  const writer = !ambiguous && !incomplete ? scoped[0] : undefined;
  // Reading back prior output or taking a caller-supplied slice can
  // govern resumption without a separate checkpoint write.
  const history =
    writer && !checkpoint && writer.target
      ? trace.io.find((io) => io.kind === 'read' && io.target === writer.target)
      : undefined;
  const resume = writer && !checkpoint ? (history ?? writer.iteration) : undefined;
  const askStart =
    writer?.iteration?.sourceHint && !history
      ? '请核对调度方在本次重试时提供的起点' +
        writer.iteration.sourceHint +
        '与上次实际写出的最后一条，无需发送参数值。'
      : undefined;
  const add = (site: Site, msg: string) =>
    items.push(hint(site, (items.length ? '' : entry.origin) + msg));
  if (writer) {
    if (writes.length > scoped.length)
      reasons.add('另有循环外的文件写入。先核对与进度更新一同出现在循环内的文件，再确认实际用途。');
    const caller = common(writer, checkpoint);
    if (caller && caller.file !== checkpoint?.file && caller.file !== resume?.file) {
      const via = writer.path.find((step) => step.file === caller.file)?.via;
      add(
        { ...caller, line: via ?? caller.line },
        '核对第 ' + caller.line + ' 行的写入调用与记录进度的先后顺序。',
      );
    }
    add(writer, '这里可能写出文件。检查中断前已落盘的最后一行和重试后的首行。');
    if (resume)
      add(
        resume,
        history
          ? '这里读取与写入同名的文件。核对已写行是如何识别和跳过的。'
          : (askStart ?? '这里开始遍历输入。请核对重试是从头遍历、跳过已写行，还是接收外部起点。'),
      );
    if (!checkpoint && !history) reasons.add(askStart ?? noProgress);
    reasons.add('静态导入和调用不能确认实际顺序。缺少中断位置与重试后的实际文件时，结果仍未知。');
  }
  if (checkpoint)
    add(
      checkpoint,
      (replaces.has(checkpoint)
        ? '这里写入临时文件，第 ' + replaces.get(checkpoint) + ' 行替换恢复时读取的文件。'
        : '') +
        '这里可能保存进度。核对恢复位置能否对应同一批输入中已写出的记录。' +
        (writer ? '' : '写入实现仍待确认。'),
    );
  if (!writer && !reasons.size)
    reasons.add(
      checkpoint ? '已找到进度线索。请确认本次生成文件的调用方或加载的写入模块。' : missing,
    );
  const next =
    writer && checkpoint && !trace.missing.size
      ? '核对 ' +
        writer.file.path +
        ' 第 ' +
        writer.line +
        ' 行写出的最后一条与 ' +
        checkpoint.file.path +
        ' 第 ' +
        checkpoint.line +
        ' 行保存的进度是否一致。'
      : writer && !checkpoint
        ? history
          ? '核对重新读取的文件能否识别上次已写出的记录，并区分两条合法同名记录。'
          : (askStart ?? noProgress)
        : [...reasons][0]!;
  return { items, reasons, next, ambiguous, incomplete, complete: !!writer && !!checkpoint };
}

// All paths are scoped to one source identity. Losing a link to a writer
// must not erase a separately identified progress write.
export function fileOutputLocations(
  files: SourceFile[],
  graph: CodeGraph,
  gaps: Set<string>,
  requested: Request[],
  links = false,
): { items: Located[]; next: string } {
  function stop(message: string) {
    gaps.add(message);
    return { items: [], next: message };
  }
  if (graph.partial) return stop('读取范围不完整，不能确认导出入口和写入位置。');
  if (requested.length > 1) return stop('原话中提到多个命令，请只指出出错时使用的那一个。');
  if (requested[0]?.kind === 'unknown')
    return stop('命令含未解析的工作目录、路径或选项。请提供相对授权根的入口文件，未运行命令。');
  const programs = new Set(
    graph.nodes.filter((n) => n.role === 'source').map((n) => n.source + '\n' + n.path),
  );
  const groups = new Map<string, Map<string, SourceFile>>();
  for (const file of files) {
    if (
      !programs.has(file.source + '\n' + file.path) &&
      posix.basename(file.path) !== 'package.json'
    )
      continue;
    let group = groups.get(file.source);
    if (!group) {
      group = new Map();
      groups.set(file.source, group);
    }
    group.set(file.path, file);
  }
  const candidates: Entry[] = [];
  try {
    for (const group of groups.values()) {
      const result = entriesFor(group, requested[0]);
      if (!result) return stop(unsafe);
      candidates.push(...result);
    }
    if (!candidates.length)
      return stop(
        requested.length ? '没有在授权工程找到原话中的入口，请核对脚本名和工作目录。' : missing,
      );
    const dedicated = candidates.filter((c) => c.dedicated);
    const entries = candidates;
    function chooseEntry() {
      const names = [...new Set(entries.map((e) => e.file.path))];
      const detail =
        names.length > 1
          ? '（' + names.slice(0, 3).join('、') + (names.length > 3 ? '等' : '') + '）'
          : '';
      return stop('有多个候选入口' + detail + '，请提供此次实际运行的命令及其工作目录。');
    }
    if (
      entries.length > 16 ||
      dedicated.length > 1 ||
      new Set(entries.map((e) => e.file.source)).size > 1
    )
      return chooseEntry();
    const trace = inspectProgram(
      groups.get(entries[0]!.file.source)!,
      entries.map((e) => e.file),
    );
    const results = entries.map((e) => locations(e, trace(e.file), links));
    const complete = results.filter((r) => r.complete);
    const preferred = dedicated[0] && results[entries.indexOf(dedicated[0])];
    const possible = complete.length ? complete : results.filter((r) => r.items.length);
    if (preferred && complete.some((r) => r !== preferred)) return chooseEntry();
    if (
      !preferred &&
      results.length > 1 &&
      (possible.length !== 1 || results.some((r) => r.ambiguous || r.incomplete))
    )
      return chooseEntry();
    const chosen = preferred ?? possible[0] ?? results[0]!;
    if (entries.length > 1)
      gaps.add('工程包含多个脚本。建议依据可达的写入和进度线索，请核对实际使用的命令。');
    for (const message of chosen.reasons) gaps.add(message);
    return { items: chosen.items, next: chosen.next };
  } catch {
    return stop('脚本语法、模块解析或读取上限使调用链不完整，请核对实际执行的命令和文件。');
  }
}
