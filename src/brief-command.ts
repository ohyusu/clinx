import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { readBounded } from './evidence.js';
import { ensure, Fault } from './identity.js';
import { Brief, Goal, Hash } from './schema.js';
import { analyzeDocument, compareDocument, type DocumentReview } from './context/document.js';

export const briefHelp = `clinx brief inspect --file FILE [--compare GOAL.json]
clinx brief select --file FILE --digest SHA256 --line N [--line N ...]
  [--as N=KIND ...] [--answer N=TEXT ...] [--save NEW_FILE]
clinx brief verify --file FILE --brief SELECTION.json
Use a UTF-8 text or Markdown file up to 512 KiB. Inspect locally and review the original lines first.
Select up to 24 lines using the exact digest. Kinds are requirement, protect, question and context.
Answer each selected question or change its role. Only selected excerpts and answers are included.
--save creates a new private file. Use it with clinx draft "Goal" --brief SELECTION.json.
Verify checks the original bytes and excerpts only. It cannot attest to roles, answers or acceptance.
No workspace is opened. Add --json for structured output.`;

// Resolve the standard macOS aliases, but never follow a user-provided
// directory link when reading source material or writing a selection.
function direct(file: string) {
  ensure(
    file.trim() && !file.endsWith(sep) && !/[\x00-\x1f\x7f]/.test(file),
    'INPUT',
    'Specify a file path',
  );
  const path = resolve(file);
  const expected =
    process.platform === 'darwin' ? path.replace(/^\/(tmp|var|etc)\//, '/private/$1/') : path;
  ensure(
    realpathSync(dirname(path)) === dirname(expected),
    'BRIEF_FILE',
    'Use a direct directory without links',
  );
  return expected;
}
function stamp(file: string) {
  const s = lstatSync(file, { bigint: true });
  ensure(s.isFile() && s.nlink === 1n, 'BRIEF_FILE', 'Use a regular file without links');
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join('/');
}
async function input(name: string, max: number) {
  const file = direct(name);
  const identity = stamp(file);
  const data = await readBounded(file, max);
  const check = () =>
    ensure(
      direct(name) === file && stamp(file) === identity,
      'DRIFT',
      'The input changed. Inspect the original again.',
      409,
    );
  check();
  return { data, check };
}
async function readSelection(file: string, goal = false) {
  const snapshot = await input(file, goal ? 2 * 1024 * 1024 : 512 * 1024);
  const parsed = JSON.parse(
    new TextDecoder('utf8', { fatal: true }).decode(snapshot.data),
  ) as unknown;
  const value = goal ? Goal.parse(parsed).brief : Brief.parse(parsed);
  ensure(value, 'NO_BRIEF', 'The supplied goal has no document selection');
  return { value, check: snapshot.check };
}
export async function readBrief(file: string): Promise<Brief> {
  return (await readSelection(file)).value;
}

const one = { type: 'string' } as const;
const many = { ...one, multiple: true } as const;
const options = {
  file: one,
  digest: one,
  compare: one,
  line: many,
  as: many,
  answer: many,
  save: one,
  brief: one,
};
function parse(action: string, args: string[]) {
  const allowed =
    action === 'inspect'
      ? ['file', 'compare']
      : action === 'select'
        ? ['file', 'digest', 'line', 'as', 'answer', 'save']
        : ['file', 'brief'];
  const seen = new Set<string>();
  try {
    const { values, tokens } = parseArgs({ args, options, tokens: true });
    for (const token of tokens) {
      ensure(
        token.kind === 'option' &&
          allowed.includes(token.name) &&
          token.value?.trim() &&
          (!seen.has(token.name) || ['line', 'as', 'answer'].includes(token.name)),
        'INPUT',
        'Use one value per option except --line, --as and --answer',
      );
      seen.add(token.name);
    }
    return values;
  } catch (e) {
    if (e instanceof Fault) throw e;
    throw new Fault('INPUT', 'Unexpected arguments. See clinx brief help.');
  }
}
function parseLine(value: string) {
  ensure(
    /^[1-9]\d{0,3}$/.test(value) && Number(value) <= 8000,
    'INPUT',
    'Expected a physical line number from 1 to 8000',
  );
  return Number(value);
}
function assignments(values: string[] | undefined, selected: Set<number>) {
  const map = new Map<number, string>();
  for (const value of values ?? []) {
    const index = value.indexOf('=');
    const line = parseLine(value.slice(0, index));
    const text = value.slice(index + 1).trim();
    ensure(
      index > 0 && text && selected.has(line) && !map.has(line),
      'INPUT',
      'Specify N=VALUE once for a selected line',
    );
    map.set(line, text);
  }
  return map;
}
function select(doc: DocumentReview, args: ReturnType<typeof parse>) {
  ensure(
    Hash.parse(args.digest) === doc.digest,
    'DRIFT',
    'The document changed. Inspect the current version before selecting lines.',
    409,
  );
  const ids = new Set(args.line?.map(parseLine));
  ensure(
    ids.size >= 1 && ids.size <= 24 && ids.size === args.line?.length,
    'INPUT',
    'Select 1 to 24 distinct lines',
  );
  const roles = assignments(args.as, ids),
    answers = assignments(args.answer, ids);
  const items = doc.items
    .filter((item) => ids.has(item.line))
    .map(({ line, quote, hash, kind, occurrences }) => {
      const role = roles.get(line) ?? kind;
      ensure(
        (role === 'question') === answers.has(line),
        'INPUT',
        'Supply an answer only for a selected question at line ' + line,
      );
      return {
        line,
        quote,
        hash,
        occurrences,
        kind: role,
        ...(answers.has(line) ? { answer: answers.get(line) } : {}),
      };
    });
  ensure(items.length === ids.size, 'INPUT', 'Select only lines listed by brief inspect');
  return Brief.parse({ ...doc, items });
}

function describe(doc: DocumentReview, comparison?: ReturnType<typeof compareDocument>) {
  return [
    'SHA-256  ' + doc.digest,
    `Read ${new Date(doc.readAt).toISOString()}   ·   ${doc.bytes} bytes   ·   ${doc.lines} lines   ·   ${doc.omitted} omitted`,
    ...(comparison
      ? [
          comparison.changed
            ? 'Source changed. Review the affected selections before revising the goal.'
            : 'Same document digest.',
          ...comparison.items.map(
            (r) =>
              'L' +
              r.line +
              '  ' +
              r.state +
              (r.currentLine !== undefined ? '   →   L' + r.currentLine : ''),
          ),
        ]
      : []),
    'Review these proposed roles and examples before selecting lines.',
    ...doc.items.flatMap((i) => [
      'L' + i.line + '  ' + i.kind + '   ' + i.quote,
      ...(i.when && i.expect ? ['    ' + i.when + '   →   ' + i.expect] : []),
    ]),
    'Use clinx brief select with the digest and the exact line numbers. No work has started.',
  ].join('\n');
}

export async function briefCommand(args: string[], json: boolean) {
  const [action, ...rest] = args;
  if (!action || ['help', '--help', '-h'].includes(action)) return briefHelp;
  ensure(['inspect', 'select', 'verify'].includes(action), 'INPUT', 'See clinx brief help');
  const v = parse(action, rest);
  ensure(v.file, 'INPUT', 'Supply the document with --file');
  if (action === 'verify') ensure(v.brief, 'INPUT', 'Supply the saved selection with --brief');
  const previous = v.compare
    ? await readSelection(v.compare, true)
    : v.brief
      ? await readSelection(v.brief)
      : undefined;
  const snapshot = await input(v.file, 512 * 1024);
  const doc = await analyzeDocument(snapshot.data);
  snapshot.check();
  previous?.check();
  if (action === 'select') {
    const selected = select(doc, v);
    if (v.save)
      writeFileSync(direct(v.save), JSON.stringify(selected, null, 2) + '\n', {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
    return selected;
  }
  const comparison = previous ? compareDocument(previous.value, doc) : undefined;
  if (action === 'verify') {
    ensure(previous && comparison, 'INPUT', 'A saved selection is required');
    const { value } = previous;
    const extentMatches =
      value.bytes === doc.bytes && value.lines === doc.lines && value.omitted === doc.omitted;
    const excerptsMatch =
      comparison.items.length === value.items.length &&
      comparison.items.every((i) => i.state === 'same') &&
      value.items.every(
        (item) => doc.items.find((d) => d.line === item.line)?.occurrences === item.occurrences,
      );
    return {
      verdict: !comparison.changed && extentMatches && excerptsMatch ? 'passed' : 'failed',
      extentMatches,
      excerptsMatch,
      scope: 'source-only',
      expected: value.digest,
      current: doc.digest,
      ...comparison,
    };
  }
  return json ? { ...doc, ...(comparison ? { comparison } : {}) } : describe(doc, comparison);
}
