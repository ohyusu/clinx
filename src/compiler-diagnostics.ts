import { canonical, sha256 } from './files.js';
import type { CompilerDiagnostic, DiagnosticComparison } from './schema.js';

// Explicit parser for plain tsc output, not tool auto-detection. Unknown text
// cannot disappear into a seemingly clean diagnostic comparison.
export function parseTypeScriptDiagnostics(text: string): CompilerDiagnostic[] {
  if (Buffer.byteLength(text, 'utf8') > 8 * 1024 * 1024)
    throw new Error('Compiler output exceeds 8 MiB');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(text))
    throw new Error('Unsupported compiler controls; select plain tsc --pretty false output');
  const normalized = text.replace(/\r\n/g, '\n');
  if (normalized.includes('\r')) throw new Error('Unsupported compiler carriage return');
  const diagnostics: CompilerDiagnostic[] = [];
  let current: CompilerDiagnostic | undefined;
  for (const [index, line] of normalized.split('\n').entries()) {
    if (!line.trim()) continue;
    const located = /^(.+?)\(([0-9]+),([0-9]+)\): error (TS[0-9]{1,8}): (.+)$/.exec(line);
    const global = /^error (TS[0-9]{1,8}): (.+)$/.exec(line);
    if (located || global) {
      const position = located ? [Number(located[2]), Number(located[3])] : null;
      if (position?.some((v) => !Number.isSafeInteger(v) || v < 1))
        throw new Error(`Invalid compiler position at line ${index + 1}`);
      if (diagnostics.length === 5000) throw new Error('Compiler output exceeds 5000 diagnostics');
      current = {
        file: located?.[1] ?? null,
        line: position?.[0] ?? null,
        column: position?.[1] ?? null,
        code: located?.[4] ?? global![1]!,
        message: located?.[5] ?? global![2]!,
      };
      diagnostics.push(current);
    } else if (/^[ \t]+\S/.test(line) && current) {
      current.message += '\n' + line;
    } else {
      throw new Error(
        `Unsupported compiler text at line ${index + 1}; select plain tsc --pretty false output and inspect raw bytes`,
      );
    }
  }
  return diagnostics;
}

export function compareCompilerDiagnostics(
  left: CompilerDiagnostic[],
  right: CompilerDiagnostic[],
): Pick<DiagnosticComparison, 'counts' | 'rows' | 'omitted'> {
  const groups = new Map<
    string,
    { diagnostic: CompilerDiagnostic; left: CompilerDiagnostic[]; right: CompilerDiagnostic[] }
  >();
  for (const [side, entries] of [
    ['left', left],
    ['right', right],
  ] as const) {
    for (const diagnostic of entries) {
      // Match full literal file/code/message with multiplicity. Exclude only
      // location: moving a line does not create a different message identity.
      const key = canonical([diagnostic.file, diagnostic.code, diagnostic.message]);
      let group = groups.get(key);
      if (!group) {
        group = { diagnostic, left: [], right: [] };
        groups.set(key, group);
      }
      group[side].push(diagnostic);
    }
  }
  const counts = { added: 0, removed: 0, unchanged: 0 };
  const rows: DiagnosticComparison['rows'] = [];
  for (const [key, group] of groups) {
    const before = group.left.length,
      after = group.right.length;
    counts.added += Math.max(0, after - before);
    counts.removed += Math.max(0, before - after);
    counts.unchanged += Math.min(before, after);
    const { file, code, message } = group.diagnostic;
    rows.push({
      identityDigest: sha256(key),
      file: file?.slice(0, 1024) ?? null,
      code,
      message: message.slice(0, 4096),
      shortened: (file?.length ?? 0) > 1024 || message.length > 4096,
      before,
      after,
      transition: !before
        ? 'added'
        : !after
          ? 'removed'
          : after > before
            ? 'increased'
            : after < before
              ? 'decreased'
              : 'unchanged',
      locations: {
        left: group.left.slice(0, 10).map(({ line, column }) => ({ line, column })),
        right: group.right.slice(0, 10).map(({ line, column }) => ({ line, column })),
        omittedLeft: Math.max(0, before - 10),
        omittedRight: Math.max(0, after - 10),
      },
    });
  }
  const order = ['added', 'increased', 'removed', 'decreased', 'unchanged'];
  rows.sort(
    (a, b) =>
      order.indexOf(a.transition) - order.indexOf(b.transition) ||
      a.identityDigest.localeCompare(b.identityDigest),
  );
  return { counts, rows: rows.slice(0, 200), omitted: Math.max(0, rows.length - 200) };
}
