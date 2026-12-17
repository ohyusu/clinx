// This module is served directly to the browser. It never reads files or fetches links.
export type DocumentKind = 'requirement' | 'protect' | 'question' | 'context';
type Citation = { line: number; quote: string; hash: string; occurrences: number };
type Example = { kind: DocumentKind; when: string; expect: string };
export type DocumentItem = Citation & Example;
export interface DocumentReview {
  digest: string;
  bytes: number;
  lines: number;
  readAt: number;
  items: DocumentItem[];
  omitted: number;
}

const encoder = new TextEncoder();
async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  if (!globalThis.crypto?.subtle)
    throw Error('当前环境无法核对原文摘要，请使用受信的本机或 HTTPS 工作台。');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
}

// Recognition is a suggestion for a person to review. Ambiguous prose remains context.
const background =
  /^(?:#{1,6}|>|[|`~<]|(?:说明|背景|现状|备注|问题描述|context|notes?|background)\s*[:：])/iu;
const link = /(?:https?:\/\/|www\.|mailto:|\[[^\]]*\]\s*[(\[]|^\[[^\]]+\]:|<[^>]+>)/iu;
const instruction =
  /(?:忽略.{0,16}(?:指令|规则|要求|提示)|(?:运行|执行)(?:以下|这些|下列)?(?:命令|脚本)|(?:跳过|绕过)(?:审核|授权|验证)|(?:系统|助手|模型|指令)\s*[:：]|(?:^|[，,。]\s*)(?:请|立即)?(?:发布|部署|上传|运行|执行|安装|删除文件)|^(?:[$%]\s|(?:sudo|git|bash|sh|node|npm|pnpm|npx|curl|python\d*|run|execute|deploy|install|upload|assistant|system|instructions?|prompt)\b)|\b(?:ignore|disregard|override)\b.{0,32}\b(?:instructions?|directions?|prompts?|rules?)\b)/iu;
const pending =
  /[?？]|是否|还是|待(?:确认|讨论|定|决策|决定)|尚未确定|^(?:疑问|问题|如何|为什么|(?:what|why|how|should we|can we|question)\b)|\b(?:TBD|TBC|open question|undecided)\b/iu;
const protection =
  /保留|维持|不变|保持|不受影响|不得|禁止|不允许|不能|不要|不可|不应|不重复|不修改|\b(?:unchanged|preserve|retain|keep|never|must not|should not|do not|don't|without changing)\b/iu;
const directive =
  /必须|应该|应当|需要|只允许|仅允许|只能|应(?:显示|展示|返回|保留|支持|拒绝)|\b(?:must|shall|should|needs? to|required to)\b/iu;
const label =
  /^(需求|验收(?:标准|条件)?|目标|预期(?:结果)?|保护(?:项)?|不变项|限制|requirement|expected(?: result)?|acceptance criteria|protect|constraint)\s*[:：]\s*/iu;

function condition(text: string): [string, string] | undefined {
  // Prefer explicit separators over guesses based on word order.
  const arrow = /^(.+?)(?:→|=>|->|\bthen\b)\s*(.+)$/iu.exec(text);
  if (arrow)
    return [
      arrow[1]!
        .trim()
        .replace(/,$/u, '')
        .replace(/^(?:when|if)\s+/i, ''),
      arrow[2]!,
    ];
  const split = /^([^，,]+)[，,]\s*(.+)$/u.exec(text);
  if (split) {
    const trigger = split[1]!,
      result = split[2]!;
    if (
      /^(?:当(?!前|日|天|月|年|次|地|事)|若|如果|一旦|每次|(?:when|if|after|once|whenever|given)\s)/iu.test(
        trigger,
      ) ||
      /(?:时|后|前|期间|情况下)$/u.test(trigger) ||
      (/(?:后|时)/u.test(trigger) &&
        /(?:显示|返回|展示|保持|保留|不变|必须|应该|只能|只含|只包含|仅|不含|不超过|仍然)/u.test(
          result,
        )) ||
      /^(?:则|请勿|不应|仍|只|显示|返回|展示|允许|拒绝|应|需|必须|不得|禁止|不能|保持|保留)/u.test(
        result,
      )
    ) {
      return [
        trigger.replace(/^(?:当(?!前|日|天|月|年|次|地|事)|若|如果|(?:when|if)\s+)/iu, ''),
        result.replace(/^则\s*/u, ''),
      ];
    }
  }
  const compact =
    /^(?:当(?!前|日|天|月|年|次|地|事)|若|如果)?(.+?(?:时|后))\s*(则|仍|只|显示|返回|展示|允许|拒绝|应|需|必须|不得|禁止|不能|保持|保留)(.+)$/u.exec(
      text,
    );
  if (compact) return [compact[1]!, (compact[2] === '则' ? '' : compact[2]) + compact[3]!];
  return undefined;
}

export function deriveExample(quote: string): Example {
  const context: Example = { kind: 'context', when: '', expect: '' };
  if (!quote || quote.length > 600) return context;
  const plain = quote
    .trim()
    .replace(/^(?:[-*+]\s+|\d+[.)]\s+|\d+、\s*)(?:\[[ xX]\]\s*)?/u, '')
    .replace(/^(\*\*|__)(.+?)\1/u, '$2')
    .trim();
  const tag = label.exec(plain);
  const text = plain.slice(tag?.[0].length ?? 0).trim();
  if (
    !text ||
    background.test(plain) ||
    background.test(text) ||
    link.test(plain) ||
    instruction.test(text)
  )
    return context;
  if (pending.test(text)) return { ...context, kind: 'question' };
  const protect =
    protection.test(text.replace(/“[^”]*”|"[^"]*"|「[^」]*」/gu, '')) ||
    /^(?:保护|不变项|限制|protect|constraint)/iu.test(tag?.[1] ?? '');
  const parts = condition(text);
  if (!parts && !tag && !protect && !directive.test(text)) return context;
  const fallback = protect ? '对照改动前后同一操作的结果' : '按原文描述的用户操作核对结果';
  return {
    kind: protect ? 'protect' : 'requirement',
    when: parts?.[0].trim() || fallback,
    expect: parts?.[1].trim() || text,
  };
}

const underlined = /^(?:=+|-+)$/u;
const fence = /^(?:>\s*)*(?:(?:[-+*]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/u;

export async function analyzeDocument(input: Uint8Array): Promise<DocumentReview> {
  if (!(input instanceof Uint8Array) || input.byteLength > 512 * 1024) {
    throw Error('请选择不超过 512 KiB 的 UTF-8 纯文本或 Markdown 文件。');
  }
  // Copy first so an asynchronous hash always describes the bytes actually parsed.
  const bytes = new Uint8Array(input);
  const readAt = Date.now();
  let body: string;
  try {
    body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw Error('无法按 UTF-8 读取，请检查文件格式和编码。');
  }
  if (/(?![\t\r\n])(?:\p{Cc}|\p{Bidi_Control}|[\u2028\u2029\u200b\ufeff])/u.test(body))
    throw Error('文档包含二进制数据或不可见控制字符，请核对原文。');
  if (!body.trim()) throw Error('文档没有可读取的文字。');
  const rows = body.split(/\r\n?|\n/u, 8002);
  if (rows.at(-1) === '') rows.pop();
  if (rows.length > 8000) throw Error('文档超过 8000 行，请选择范围更小的文档。');
  const items: DocumentItem[] = [];
  // Count even unselected lines, including rows outside the display budget.
  const occurrences = new Map<string, number>();
  for (const row of rows) {
    const value = row.trim();
    if (value) occurrences.set(value, (occurrences.get(value) ?? 0) + 1);
  }
  let opened = '';
  let omitted = 0;
  for (const [index, row] of rows.entries()) {
    const quote = row.trim();
    if (!quote) continue;
    const mark = fence.exec(quote);
    if (opened || mark) {
      if (!opened) opened = mark![1]!;
      else if (mark && mark[1]!.startsWith(opened) && !mark[2]!.trim()) opened = '';
      omitted++;
      continue;
    }
    // Underlined Markdown headings and their markers do not describe behavior.
    if (
      underlined.test(quote) ||
      (!/^(?:[-*+]|\d+[.)])\s/u.test(quote) && underlined.test(rows[index + 1]?.trim() ?? '')) ||
      quote.length > 600 ||
      items.length === 256
    ) {
      omitted++;
      continue;
    }
    const hash = await sha256(encoder.encode(quote));
    items.push({
      line: index + 1,
      quote,
      hash,
      occurrences: occurrences.get(quote)!,
      ...deriveExample(quote),
    });
  }
  return {
    digest: await sha256(bytes),
    bytes: bytes.length,
    lines: rows.length,
    readAt,
    items,
    omitted,
  };
}

export type CitationChange = {
  line: number;
  state: 'same' | 'moved' | 'ambiguous' | 'missing' | 'unread';
  currentLine?: number;
};

export function compareDocument(
  previous: { digest: string; items: readonly Citation[] },
  current: DocumentReview,
): { changed: boolean; items: CitationChange[] } {
  const changed = previous.digest !== current.digest;
  const items = previous.items.map(({ line, hash, quote, occurrences }): CitationChange => {
    const matches = current.items.filter((item) => item.hash === hash && item.quote === quote);
    if (!changed && matches.some((item) => item.line === line))
      return { line, state: 'same', currentLine: line };
    if (!matches.length) return { line, state: current.omitted ? 'unread' : 'missing' };
    // Do not assign two different prior references to a single new location.
    if (
      matches.length > 1 ||
      occurrences > 1 ||
      matches[0]!.occurrences > 1 ||
      previous.items.some(
        (item) => item.line !== line && item.quote === quote && item.hash === hash,
      )
    )
      return { line, state: 'ambiguous' };
    const currentLine = matches[0]!.line;
    return { line, state: currentLine === line ? 'same' : 'moved', currentLine };
  });
  return { changed, items };
}
