import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { exactJson } from '../exact-json.js';
import { bytesHash, digest, ensure } from '../identity.js';

export interface ArtifactComparisonInput {
  root: string;
  expected: string;
  normal: string;
  recovered: string;
  format: 'csv' | 'tsv' | 'ndjson';
  key: string;
}

const fileLimit = 4 * 1024 * 1024;
const recordLimit = 50_000;
const lineLimit = 256 * 1024;
const columnLimit = 256;
const roleLabels = { expected: '基准', normal: '正常导出', recovered: '恢复导出' };
type Role = keyof typeof roleLabels;
const reasons = {
  root: '请指定可读、无链接的本机目录，不能使用文件系统根目录',
  path: '请选择目录内无链接的直接相对路径',
  file: '需要稳定、可读、无其他硬链接的普通文件',
  alias: '请为三种用途分别提供独立文件',
  drift: '核对期间文件或目录发生变化，请在写入结束后重试',
  size: '单个文件不能超过 4 MiB',
  encoding: '需要 UTF-8 文本，开头最多一个 BOM，不含零字节',
  empty: '没有可比较的数据记录',
  limit: '记录数不能超过 50000 条',
  header: '需要唯一非空的 CSV 或 TSV 列名和指定键列，最多 256 列',
  csv: '请核对 CSV 或 TSV 双引号、分隔符和列数',
  line: '单条 NDJSON 不能超过 256 KiB',
  ndjson: '请在每行放一个有效的 JSON 对象，避免重复属性和不精确数值',
  key: '每条记录都需要指定的键，其值须为非空字符串或安全整数',
  duplicate: '基准键有重复，请确认一条记录的唯一标识',
  reference: '基准不可用，无法判断差异',
};
type Issue = { code: keyof typeof reasons; row?: number; firstRow?: number };

const labels = {
  duplicate: '重复',
  missing: '缺失',
  extra: '额外',
  changed: '内容变化',
  reordered: '错序',
};
type Kind = keyof typeof labels;
type Example = { kind: Kind; expectedRow?: number; actualRow?: number; firstRow?: number };
type Differences = Record<Kind, number> & {
  formatOnly: boolean;
  firstByte: number;
  examples: Example[];
};
interface Observation {
  status: 'reference' | 'match' | 'different' | 'inconclusive';
  digest?: string;
  bytes?: number;
  rows?: number;
  issue?: Issue;
  differences?: Differences;
}
export interface ArtifactComparison {
  status: 'match' | 'different' | 'inconclusive';
  format: ArtifactComparisonInput['format'];
  keyDigest: string;
  expected: Observation;
  normal: Observation;
  recovered: Observation;
  message: string;
}

class Unavailable extends Error {
  constructor(readonly issue: Issue) {
    super(reasons[issue.code]);
  }
}

function reject(code: Issue['code'], row?: number): never {
  throw new Unavailable(row ? { code, row } : { code });
}

const unsafe = /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;
function directory(root: string) {
  const requested = resolve(root);
  const base =
    process.platform === 'darwin'
      ? requested.replace(/^\/(tmp|var|etc)(?=\/|$)/, '/private/$1')
      : requested;
  const meta = lstatSync(base, { bigint: true });
  if (!basename(base) || !meta.isDirectory() || realpathSync.native(root) !== base) reject('root');
  return { base, meta };
}

function direct(base: string, local: string) {
  const parts = local.replace(/^\.\//, '').split('/');
  if (
    parts.length > 64 ||
    /[\\:]/.test(local) ||
    unsafe.test(local) ||
    parts.some((s) => !s || s === '.' || s === '..')
  )
    reject('path');
  let path = base;
  for (const part of parts.slice(0, -1)) {
    path = join(path, part);
    if (!lstatSync(path).isDirectory()) reject('path');
  }
  const file = join(path, parts.at(-1)!);
  const meta = lstatSync(file, { bigint: true });
  if (meta.isSymbolicLink() || realpathSync.native(file) !== file) reject('path');
  if (!meta.isFile() || meta.nlink !== 1n) reject('file');
  if (meta.size > BigInt(fileLimit)) reject('size');
  return { file, meta };
}

function same(before: BigIntStats, after: BigIntStats) {
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.nlink !== after.nlink ||
    before.size !== after.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  )
    reject('drift');
}

function capture(base: string, local: string, seen: Set<string>) {
  const { file, meta } = direct(base, local);
  const id = meta.dev + '/' + meta.ino;
  if (seen.has(id)) reject('alias');
  seen.add(id);
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    same(meta, fstatSync(fd, { bigint: true }));
    same(meta, direct(base, local).meta);
    const data = Buffer.alloc(Number(meta.size) + 1);
    let offset = 0;
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, offset);
      if (!n) break;
      offset += n;
    }
    if (offset !== Number(meta.size)) reject('drift');
    same(meta, fstatSync(fd, { bigint: true }));
    return {
      raw: data.subarray(0, offset),
      recheck() {
        same(meta, direct(base, local).meta);
      },
    };
  } finally {
    closeSync(fd);
  }
}

// Compact escaped quotes in one buffer, even for a field made entirely of
// quote pairs. A UTF-8 continuation byte can never be an ASCII quote.
function unescapeCsv(field: string) {
  if (!field.includes('"')) return field;
  const bytes = Buffer.from(field);
  let written = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    bytes[written++] = byte;
    if (byte === 0x22) i++;
  }
  return bytes.toString('utf8', 0, written);
}

// CSV positions are logical data records, even with embedded newlines in a quoted field.
function* delimitedRecords(text: string, delimiter: ',' | '\t') {
  const stop = delimiter + '\r\n"';
  let cursor = 0,
    row = 0;
  while (cursor < text.length) {
    const fields: string[] = [];
    for (;;) {
      if (fields.length === columnLimit) reject(row ? 'csv' : 'header', row);
      if (text[cursor] === '"') {
        const start = ++cursor;
        for (;;) {
          const end = text.indexOf('"', cursor);
          if (end < 0) reject(row ? 'csv' : 'header', row);
          cursor = end + 1;
          if (text[cursor] !== '"') {
            fields.push(unescapeCsv(text.slice(start, end)));
            break;
          }
          cursor++;
        }
      } else {
        const start = cursor;
        while (cursor < text.length && !stop.includes(text[cursor]!)) cursor++;
        fields.push(text.slice(start, cursor));
      }
      if (text[cursor] !== delimiter) break;
      cursor++;
    }
    if (cursor < text.length) {
      if (text.startsWith('\r\n', cursor)) cursor += 2;
      else if (text[cursor] === '\n') cursor++;
      else reject(row ? 'csv' : 'header', row);
    }
    yield fields;
    row++;
  }
}

type Key = string | number;
type Row = { id: Key; content: string; row: number };
interface Table {
  rows: Row[];
  first: Map<Key, Row>;
  schema?: string;
}

// Bound the work spent checking exact numeric representations, including very
// long fractional tails. Digits in quoted identifiers are not numbers.
function checkNumbers(line: string, row: number) {
  let quoted = false,
    digits = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted && c === '\\') i++;
    else if (c === '"') quoted = !quoted;
    else if (!quoted && c >= '0' && c <= '9') {
      if (++digits > 256) reject('ndjson', row);
    } else digits = 0;
  }
}

function malformedUnicode(value: unknown): boolean {
  if (typeof value === 'string') return /[\ud800-\udfff]/u.test(value);
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(malformedUnicode);
  return Object.entries(value).some(
    ([name, item]) => malformedUnicode(name) || malformedUnicode(item),
  );
}

function readTable(raw: Buffer, { key, format }: ArtifactComparisonInput, reference: boolean) {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    reject('encoding');
  }
  if (text.startsWith('\uFEFF') || text.includes('\x00')) reject('encoding');
  const table: Table = { rows: [], first: new Map() };
  function record(id: unknown, value: unknown) {
    const row = table.rows.length + 1;
    if (row > recordLimit) reject('limit', row);
    if (typeof id === 'string') {
      if (!id.trim() || malformedUnicode(id)) reject('key', row);
    } else if (typeof id !== 'number' || !Number.isSafeInteger(id)) reject('key', row);
    if (format === 'ndjson' && malformedUnicode(value)) reject('ndjson', row);
    const item = { id, content: digest(value), row };
    const first = table.first.get(item.id);
    if (first && reference) throw new Unavailable({ code: 'duplicate', row, firstRow: first.row });
    if (!first) table.first.set(item.id, item);
    table.rows.push(item);
  }

  if (format === 'csv' || format === 'tsv') {
    const input = delimitedRecords(text, format === 'csv' ? ',' : '\t');
    const columns = input.next().value;
    if (!columns) reject('empty');
    const index = columns.indexOf(key);
    if (index < 0 || columns.some((c) => !c.trim()) || new Set(columns).size !== columns.length)
      reject('header');
    const names = [...columns].sort();
    table.schema = digest(names);
    const order = names.map((name) => columns.indexOf(name));
    for (const fields of input) {
      if (fields.length !== columns.length) reject('csv', table.rows.length + 1);
      record(
        fields[index],
        order.map((i) => fields[i]),
      );
    }
  } else {
    let start = 0;
    while (start < text.length) {
      const row = table.rows.length + 1;
      const nl = text.indexOf('\n', start);
      const end = nl < 0 ? text.length : nl;
      const line = text.slice(start, nl >= 0 && text[end - 1] === '\r' ? end - 1 : end);
      if (Buffer.byteLength(line) > lineLimit) reject('line', row);
      if (line.includes('\r')) reject('ndjson', row);
      checkNumbers(line, row);
      let data: unknown;
      try {
        data = exactJson(line);
      } catch {
        reject('ndjson', row);
      }
      if (!data || Array.isArray(data) || typeof data !== 'object') reject('ndjson', row);
      if (!Object.hasOwn(data, key)) reject('key', row);
      record((data as Record<string, unknown>)[key], data);
      start = end + 1;
    }
  }
  if (!table.rows.length) reject('empty');
  return table;
}

function compareRows(expected: Table, actual: Table, firstByte: number): Differences {
  const result: Differences = {
    duplicate: 0,
    missing: 0,
    extra: 0,
    changed: 0,
    reordered: 0,
    formatOnly: true,
    firstByte,
    examples: [],
  };
  function note(kind: Kind, sample: Omit<Example, 'kind'>) {
    result.formatOnly = false;
    if (result[kind]++ === 0) result.examples.push({ kind, ...sample });
  }

  // Compare the order of *shared first occurrences*. A single inserted or
  // missing record should not make every later row look out of order.
  const shared = expected.rows.filter((r) => actual.first.has(r.id));
  let position = 0;
  for (const { id, row: actualRow, content } of actual.rows) {
    const firstRow = actual.first.get(id)!.row;
    const wanted = expected.first.get(id);
    if (firstRow !== actualRow) {
      note('duplicate', { actualRow, firstRow });
    } else if (!wanted) {
      note('extra', { actualRow });
    } else {
      if (shared[position++]!.id !== id) note('reordered', { expectedRow: wanted.row, actualRow });
    }
    if (wanted && (wanted.content !== content || expected.schema !== actual.schema))
      note('changed', { expectedRow: wanted.row, actualRow });
  }
  for (const { id, row } of expected.rows)
    if (!actual.first.has(id)) note('missing', { expectedRow: row });
  return result;
}

interface Sample {
  observation: Observation;
  captured?: ReturnType<typeof capture>;
  table?: Table;
}

function observe(
  input: ArtifactComparisonInput,
  base: string,
  role: Role,
  seen: Set<string>,
  reference?: Sample,
) {
  const sample: Sample = { observation: { status: 'inconclusive' } };
  try {
    sample.captured = capture(base, input[role], seen);
    const { raw } = sample.captured;
    sample.observation.bytes = raw.length;
    sample.observation.digest = bytesHash(raw);
    // Byte-identical, independently read files have the same decoded records.
    sample.table =
      reference?.table && reference.captured!.raw.equals(raw)
        ? reference.table
        : readTable(raw, input, role === 'expected');
    sample.observation.rows = sample.table.rows.length;
  } catch (error) {
    sample.observation.issue = error instanceof Unavailable ? error.issue : { code: 'file' };
  }
  return sample;
}

function against(expected: Sample, actual: Sample): Observation {
  const { observation } = actual;
  if (observation.issue) return observation;
  if (expected.observation.issue) return { ...observation, issue: { code: 'reference' } };
  const left = expected.captured!.raw;
  const right = actual.captured!.raw;
  if (left.equals(right)) return { ...observation, status: 'match' };
  let index = 0;
  while (index < left.length && index < right.length && left[index] === right[index]) index++;
  const differences = compareRows(expected.table!, actual.table!, index + 1);
  return { ...observation, status: 'different', differences };
}

function describe(role: Role, observation: Observation) {
  const { issue, differences, rows } = observation;
  const label = roleLabels[role];
  if (issue) {
    const where = issue.row ? '第 ' + issue.row + ' 条' : '';
    const original = issue.firstRow ? '（首次在第 ' + issue.firstRow + ' 条）' : '';
    return label + where + original + '无法核对。' + reasons[issue.code] + '。';
  }
  const prefix = label + ' ' + rows + ' 条';
  if (!differences) return prefix + (role === 'expected' ? '，键唯一。' : '，与基准逐字节一致。');
  const details = differences.examples.map(({ kind, actualRow, expectedRow, firstRow }) => {
    const positions = [
      expectedRow && '基准第 ' + expectedRow + ' 条',
      firstRow && '首次在第 ' + firstRow + ' 条',
      actualRow && '实际第 ' + actualRow + ' 条',
    ].filter(Boolean);
    return labels[kind] + ' ' + differences[kind] + ' 条（' + positions.join('，') + '）';
  });
  if (differences.formatOnly) details.push('记录内容与顺序一致，文件格式有差异');
  return (
    prefix + '，' + details.join('，') + '。首个不同字节在第 ' + differences.firstByte + ' 位。'
  );
}

/**
 * Local observation only. Files can be compared without assuming that they
 * came from the same input batch or that either run used a particular build.
 * Neither file paths nor field values are included in the returned report.
 */
export function compareArtifacts(input: ArtifactComparisonInput): ArtifactComparison {
  ensure(
    input &&
      (input.format === 'csv' || input.format === 'tsv' || input.format === 'ndjson') &&
      [input.root, input.expected, input.normal, input.recovered, input.key].every(
        (s) => typeof s === 'string' && s.trim() && s.length <= 4096,
      ) &&
      !unsafe.test(input.key) &&
      !unsafe.test(input.root),
    'INPUT',
    '请提供本机目录、三份文件、csv、tsv 或 ndjson 格式和稳定键的字段名。',
  );
  let root: ReturnType<typeof directory> | undefined;
  try {
    root = directory(input.root);
  } catch {
    // Avoid returning local paths from OS errors.
  }
  const seen = new Set<string>();
  const read = (role: Role, reference?: Sample): Sample =>
    root
      ? observe(input, root.base, role, seen, reference)
      : { observation: { status: 'inconclusive', issue: { code: 'root' } } };
  const baseline = read('expected');
  const control = read('normal', baseline);
  const replay = read('recovered', baseline);
  if (root) {
    try {
      for (const sample of [baseline, control, replay]) sample.captured?.recheck();
      const current = directory(input.root);
      if (
        current.base !== root.base ||
        current.meta.dev !== root.meta.dev ||
        current.meta.ino !== root.meta.ino
      )
        reject('drift');
    } catch {
      for (const sample of [baseline, control, replay])
        sample.observation = { status: 'inconclusive', issue: { code: 'drift' } };
    }
  }

  const expected = baseline.observation;
  if (!expected.issue) expected.status = 'reference';
  const normal = against(baseline, control);
  const recovered = against(baseline, replay);
  const status =
    normal.issue || recovered.issue
      ? 'inconclusive'
      : normal.status === 'match' && recovered.status === 'match'
        ? 'match'
        : 'different';
  const message = [
    describe('expected', expected),
    describe('normal', normal),
    describe('recovered', recovered),
    '只核对了本机文件。请独立确认基准、输入批次、实际运行版本和中断位置。未执行工程命令或记录验收。',
  ].join('\n');
  return {
    status,
    format: input.format,
    keyDigest: bytesHash(input.key),
    expected,
    normal,
    recovered,
    message,
  };
}
