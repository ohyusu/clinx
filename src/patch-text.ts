import { isReviewDiff } from './answer.js';

// The patch names only identify entries in a caller-supplied map. No I/O,
// path resolution, offset search, application or result file generation.
const fileLimit = 2 * 1024 * 1024;
const totalLimit = 8 * 1024 * 1024;
const maxFiles = 32;
const marker = '\\ No newline at end of file';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

type Hunk = { start: number; before: string[]; newEOF: boolean };
type Target = { path: string; hunks: Hunk[] };
type Comparison = {
  path: string;
  state: 'match' | 'mismatch' | 'missing' | 'unsupported';
  line?: number;
  hunks: number;
};

// Git normally quotes non-ASCII pathname bytes as octal escapes. Do not
// decode ASCII escapes, alternate separators or shell syntax as names.
function label(raw: string): string | null {
  if (!raw.startsWith('"')) return raw;
  if (!raw.endsWith('"')) return null;
  const inner = raw.slice(1, -1);
  if (!inner.includes('\\')) return inner;
  if (!/^(?:[\x20-\x21\x23-\x5b\x5d-\x7e]|\\[23][0-7]{2})+$/u.test(inner)) return null;
  const bytes = inner.replace(/\\([23][0-7]{2})/gu, (_, octal: string) =>
    String.fromCharCode(parseInt(octal, 8)),
  );
  try {
    return utf8.decode(Uint8Array.from(bytes, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

function portable(path: string) {
  if (path.length > 1024 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"\\|?*]|%(?:2f|2e|5c)/iu.test(path))
    return false;
  return path
    .split('/')
    .every(
      (component) =>
        !!component &&
        component.length <= 255 &&
        component.trim() === component &&
        !component.endsWith('.') &&
        !/^(?:\.git|(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?)$/iu.test(component),
    );
}

function targetPath(left: string, right: string) {
  const a = label(left),
    b = label(right);
  if (!a || !b) return null;
  const path =
    a === b
      ? a
      : a.startsWith('a/') && b.startsWith('b/') && a.slice(2) === b.slice(2)
        ? a.slice(2)
        : null;
  if (!path || !portable(path)) return null;
  const normalized = path.normalize('NFKC');
  if (!portable(normalized) || normalized.split('/').length !== path.split('/').length) return null;
  return path;
}

const header = (line: string) => line.replace(/\r$/u, '');
function parse(diff: string): Target[] | null {
  // The shared validator bounds the diff, rejects control characters and
  // verifies line counts. Only check a narrower, unambiguous subset here.
  if (typeof diff !== 'string' || !isReviewDiff(diff)) return null;
  const lines = diff.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const targets: Target[] = [];
  const keys: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (targets.length >= maxFiles) return null;
    let gitHeader;
    if (lines[i]!.startsWith('diff --git ')) {
      gitHeader = header(lines[i++]!);
      if (lines[i]?.startsWith('index ')) {
        const index = /^index ([a-f0-9]{1,64})\.\.([a-f0-9]{1,64})(?: 100(?:644|755))?$/iu.exec(
          header(lines[i++]!),
        );
        if (!index || /^0+$/u.test(index[1]!) || /^0+$/u.test(index[2]!)) return null;
      }
    }
    if (!lines[i]?.startsWith('--- ') || !lines[i + 1]?.startsWith('+++ ')) return null;
    const left = header(lines[i++]!).slice(4).replace(/\t$/u, '');
    const right = header(lines[i++]!).slice(4).replace(/\t$/u, '');
    if (gitHeader && gitHeader !== 'diff --git ' + left + ' ' + right) return null;
    const path = targetPath(left, right);
    if (!path) return null;
    const key = path.normalize('NFKC').toUpperCase().toLowerCase();
    if (keys.some((k) => k === key || k.startsWith(key + '/') || key.startsWith(k + '/')))
      return null;
    keys.push(key);

    const hunks: Hunk[] = [];
    let oldEnd = 0,
      newEnd = 0,
      oldEOF = false,
      newEOF = false;
    while (lines[i]?.startsWith('@@')) {
      if (oldEOF || newEOF) return null;
      const coordinates =
        /^@@ -([1-9]\d*)(?:,([1-9]\d*))? \+(0|[1-9]\d*)(?:,(0|[1-9]\d*))? @@(?: .*)?$/u.exec(
          header(lines[i++]!),
        );
      if (!coordinates) return null;
      const start = Number(coordinates[1]),
        oldCount = Number(coordinates[2] ?? 1);
      const newStart = Number(coordinates[3]),
        newCount = Number(coordinates[4] ?? 1);
      // Hunk coordinates are one-based. A zero-length deletion destination
      // points at the preceding line. Unchanged gaps must agree on both sides.
      const from = start - 1,
        to = newStart - Number(newCount > 0);
      if (
        from < oldEnd ||
        from - oldEnd !== to - newEnd ||
        from + oldCount > fileLimit ||
        to + newCount > fileLimit + 32768
      )
        return null;
      oldEnd = from + oldCount;
      newEnd = to + newCount;
      const before: string[] = [];
      let after = 0,
        changed = false;
      while (before.length < oldCount || after < newCount) {
        const line = lines[i++]!;
        const old = line[0] !== '+';
        const next = line[0] !== '-';
        if ((old && oldEOF) || (next && newEOF)) return null;
        if (line[0] !== ' ') changed = true;
        const end = header(lines[i] ?? '') === marker;
        if (end) {
          i++;
          if (line.length === 1 || line.endsWith('\r')) return null;
          if (old) oldEOF = true;
          if (next) newEOF = true;
        }
        // Retain the carriage return in a CRLF payload, unlike structural
        // headers. The absence of a final LF requires an explicit marker.
        if (old) before.push(line.slice(1) + (end ? '' : '\n'));
        if (next) after++;
      }
      if (!changed) return null;
      hunks.push({ start, before, newEOF });
    }
    if (!hunks.length) return null;
    targets.push({ path, hunks });
  }
  return targets;
}

export function patchPaths(diff: string): string[] | null {
  return parse(diff)?.map((t) => t.path) ?? null;
}

// Scan only forwards. Avoid splitting very long files into millions of
// strings or returning any original text, even on the first mismatch.
function compare(target: Target, bytes: Uint8Array): Comparison {
  const info = { path: target.path, hunks: target.hunks.length };
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return { ...info, state: 'unsupported' };
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]|\r(?!\n)/u.test(text))
    return { ...info, state: 'unsupported' };
  let pos = 0,
    line = 1;
  for (const hunk of target.hunks) {
    while (line < hunk.start) {
      const next = text.indexOf('\n', pos);
      if (next === -1) return { ...info, state: 'mismatch', line: hunk.start };
      pos = next + 1;
      line++;
    }
    for (const expected of hunk.before) {
      if (
        !text.startsWith(expected, pos) ||
        (!expected.endsWith('\n') && pos + expected.length !== text.length)
      )
        return { ...info, state: 'mismatch', line };
      pos += expected.length;
      line++;
    }
    if (hunk.newEOF && pos !== text.length) return { ...info, state: 'mismatch', line };
  }
  return { ...info, state: 'match' };
}

export function comparePatchText(
  diff: string,
  originals: ReadonlyMap<string, Uint8Array>,
): Comparison[] | null {
  const targets = parse(diff);
  if (!targets) return null;
  const inputs = targets.map((t) => originals.get(t.path));
  const total = inputs.reduce((n, b) => n + (b?.byteLength ?? 0), 0);
  return targets.map((t, i): Comparison => {
    const b = inputs[i];
    const info = { path: t.path, hunks: t.hunks.length };
    if (b === undefined) return { ...info, state: 'missing' };
    if (!(b instanceof Uint8Array) || b.byteLength > fileLimit || total > totalLimit)
      return { ...info, state: 'unsupported' };
    return compare(t, b);
  });
}
