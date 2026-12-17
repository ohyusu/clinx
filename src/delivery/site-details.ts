import type { Page, JSHandle, ElementHandle } from 'playwright-core';
import { Fault } from '../identity.js';
import { validButtonName, validResultText } from './site-actions.js';

export interface DetailField {
  selector: string;
  field: string[];
  valueType: 'number' | 'string' | 'boolean' | 'null';
  values: string[];
}

// An inert disclosure can have a noun as its title, even when the same
// words on an action button could imply starting a job.
export function validDetailsName(name: string): boolean {
  return (
    typeof name === 'string' &&
    validButtonName(
      name.replace(/^(?:本次|最近|上次|历史|当前)?运行(?=(?:原始)?(?:记录|日志|报告|详情)$)/u, ''),
    )
  );
}
const privateText =
  /passw|pwd|credential|secret|token|session|auth|cookie|private|key|bearer|csrf|otp\b|pin\b|mail|phone|mobile|address|user|customer|contact|account|card|passport|ssn|personal|signature|nonce|url|request|response|headers?|payload|body|path|(?:^|[^a-z])ip(?:$|[^a-z])|constructor|prototype|密码|密钥|口令|令牌|验证码|身份证|手机|电话|邮箱|联系|账号|账户|姓名|地址|银行卡|密文|隐私|\d{4}|[a-z0-9]{24}/iu;
const identifier = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const safe = (s: string) => !privateText.test(s) && !privateText.test(s.replace(/[\s_-]+/g, ''));
export function validDetailValue(type: DetailField['valueType'], value: string): boolean {
  if (typeof value !== 'string' || !validResultText(value) || value.includes('\n') || !safe(value))
    return false;
  switch (type) {
    case 'number':
      return /^-?(?:0|[1-9]\d{0,2})$/.test(value) && value !== '-0';
    case 'boolean':
      return value === 'true' || value === 'false';
    case 'null':
      return value === 'null';
    case 'string':
      return true;
    default:
      return false;
  }
}
export function validDetailField(value: DetailField): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    Object.keys(value).sort().join(',') === 'field,selector,valueType,values' &&
    typeof value.selector === 'string' &&
    value.selector.startsWith('pre#') &&
    identifier.test(value.selector.slice(4)) &&
    safe(value.selector.slice(4)) &&
    Array.isArray(value.field) &&
    value.field.length > 0 &&
    value.field.length <= 4 &&
    Array.from(value.field).every((s) => typeof s === 'string' && identifier.test(s) && safe(s)) &&
    safe(value.field.join('')) &&
    Array.isArray(value.values) &&
    value.values.length === 1 &&
    validDetailValue(value.valueType, value.values[0]!)
  );
}

interface View {
  localName: string;
  namespaceURI: string;
  open: boolean;
  id: string;
  innerText: string;
  textContent: string;
  parentElement: View | null;
  childElementCount: number;
  querySelectorAll(q: string): View[];
  querySelector(q: string): View | null;
  closest(q: string): View | null;
  getBoundingClientRect(): { width: number; height: number };
  getAttribute(q: string): string | null;
  checkVisibility(options: Record<string, boolean>): boolean;
}
interface Activation {
  isTrusted: boolean;
  composedPath(): unknown[];
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

// Runs in Chromium. Keep the exact summary and its parent in this realm,
// and only return bounded candidate scalars, never the record itself.
function disclosures({
  privatePattern,
  identifierPattern,
}: {
  privatePattern: string;
  identifierPattern: string;
}) {
  const { document: doc, getComputedStyle } = globalThis as unknown as {
    document: {
      querySelectorAll(q: string): View[];
      addEventListener(t: string, fn: (ev: Activation) => void, capture: boolean): void;
      removeEventListener(t: string, fn: (ev: Activation) => void, capture: boolean): void;
    };
    getComputedStyle(node: View): { pointerEvents: string };
  };
  const privateText = new RegExp(privatePattern, 'iu'),
    identifier = new RegExp(identifierPattern);
  const guard =
    'a,form,label,button,textarea,select,input,[form],[disabled],[role],[href],[inert],[hidden],[aria-hidden=true],[aria-disabled=true],[contenteditable],[onclick],[data-href],[download]';
  const native = (v: View, tag: string) =>
    v.namespaceURI === 'http://www.w3.org/1999/xhtml' && v.localName === tag;
  const visible = (node: View) => {
    const { height, width } = node.getBoundingClientRect();
    return (
      height > 0 &&
      width > 0 &&
      node.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
        contentVisibilityAuto: true,
      }) &&
      !node.closest(guard)
    );
  };
  const label = (node: View) => (node.textContent ?? '').trim().replace(/\s+/g, ' ');
  function find(open: boolean) {
    const nodes = Array.from(doc.querySelectorAll('summary,button,[role=button]')).filter(
      (v) => !v.closest('pre'),
    );
    if (nodes.length > 256) return [];
    const labels = nodes.map(label);
    return nodes.filter((summary, i) => {
      const parent = summary.parentElement;
      const title = labels[i];
      return (
        title &&
        title.length <= 80 &&
        labels.indexOf(title) === labels.lastIndexOf(title) &&
        native(summary, 'summary') &&
        parent &&
        native(parent, 'details') &&
        parent.open === open &&
        !parent.parentElement?.closest('details') &&
        !parent.getAttribute('name') &&
        parent.querySelectorAll(':scope > summary').length === 1 &&
        !summary.closest(
          '[aria-label],[aria-labelledby],[aria-expanded],[onmousedown],[onpointerdown]',
        ) &&
        !summary.querySelector(guard + ',img,svg,iframe,script,style,details,[tabindex]') &&
        summary.innerText?.trim() === title &&
        visible(summary) &&
        getComputedStyle(summary).pointerEvents !== 'none'
      );
    });
  }
  const candidates = find(false);
  const names = candidates.map(label);
  const parents = candidates.map((n) => n.parentElement);
  let node: View | undefined,
    parent: View | null | undefined,
    name = '';
  let records: { record: View; id: string }[] = [];
  const choose = (requested: string) => {
    name = requested;
    const index = names.indexOf(name);
    node = candidates[index];
    parent = parents[index];
    const rows = parent?.querySelectorAll('pre[id]') ?? [];
    if (rows.length <= 8) records = Array.from(rows, (record) => ({ record, id: record.id }));
    return node;
  };
  const current = (open: boolean) =>
    !!node && node.parentElement === parent && label(node) === name && find(open).includes(node);
  let delivered = false,
    blocked = false;
  const capture = (event: Activation) => {
    if (
      !delivered &&
      !blocked &&
      event.isTrusted &&
      event.composedPath().includes(node) &&
      current(false)
    ) {
      delivered = true;
      return;
    }
    blocked = true;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const expanded = () => delivered && !blocked && current(true);
  function parse(text: string, selector: string): DetailField[] {
    // JSON.parse validates grammar but would erase duplicate keys and round
    // numbers. Check the original tokens, including keys inside skipped arrays.
    const root = JSON.parse(text);
    if (!root || typeof root !== 'object' || Array.isArray(root)) return [];
    const stack: Set<string>[] = [];
    let count = 0;
    for (const match of text.matchAll(
      /"(?:[^"\\]|\\.)*"|[{}[\]]|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi,
    )) {
      const token = match[0];
      if (++count > 768) return [];
      if (token === '{' || token === '[') {
        if (stack.length >= 8) return [];
        stack.push(new Set());
      } else if (token === '}' || token === ']') stack.pop();
      else if (token.startsWith('"')) {
        if (/^\s*:/.test(text.slice(match.index + token.length))) {
          const key = JSON.parse(token),
            keys = stack.at(-1);
          if (!keys || keys.has(key)) return [];
          keys.add(key);
        }
      } else if (!Number.isSafeInteger(Number(token)) || String(Number(token)) !== token) return [];
    }
    const out: DetailField[] = [];
    const visit = (object: Record<string, unknown>, path: string[]) => {
      for (const [key, item] of Object.entries(object)) {
        const field = [...path, key];
        if (
          !identifier.test(key) ||
          privateText.test(key) ||
          privateText.test(field.join('').replace(/[_-]/g, ''))
        )
          continue;
        if (item !== null && typeof item === 'object') {
          if (field.length < 4 && !Array.isArray(item))
            visit(item as Record<string, unknown>, field);
          continue;
        }
        const value = String(item);
        if (
          !value ||
          value.length > 80 ||
          privateText.test(value) ||
          privateText.test(value.replace(/[\s_-]/g, '')) ||
          /[\n\r@:/\\]/.test(value)
        )
          continue;
        out.push({
          selector,
          field,
          valueType: (item === null ? 'null' : typeof item) as DetailField['valueType'],
          values: [value],
        });
      }
    };
    visit(root, []);
    return out;
  }
  return {
    choose,
    names,
    ready: () => current(false),
    arm: () => doc.addEventListener('click', capture, true),
    finish: () => {
      doc.removeEventListener('click', capture, true);
      return expanded();
    },
    fields: () => {
      if (!expanded() || !parent) return [];
      if (records.length !== parent.querySelectorAll('pre[id]').length) return [];
      const output: DetailField[] = [];
      for (const { record, id } of records) {
        if (
          record.id !== id ||
          !native(record, 'pre') ||
          record.closest('details') !== parent ||
          record.closest('summary') ||
          record.childElementCount ||
          !visible(record) ||
          !identifier.test(record.id) ||
          privateText.test(record.id) ||
          doc.querySelectorAll('#' + record.id).length !== 1
        )
          continue;
        const text = record.textContent;
        if (!text || text.length > 16384 || record.innerText !== text) continue;
        try {
          output.push(...parse(text, 'pre#' + record.id));
        } catch {
          /* Malformed records offer no fields. */
        }
      }
      return output;
    },
  };
}
const inspect = (page: Page) =>
  page.evaluateHandle(disclosures, {
    privatePattern: privateText.source,
    identifierPattern: identifier.source,
  });
const unavailable = () =>
  new Fault('SITE_DETAILS', '详情未能唯一定位或确认展开，请重新观察。', 409);
type Pinned = JSHandle<ReturnType<typeof disclosures>>;
const offered = new WeakMap<Page, Pinned>();
const opened = new WeakMap<Page, { ticket: Pinned; name: string; url: string }>();

export async function siteDetails(page: Page): Promise<string[]> {
  await offered
    .get(page)
    ?.dispose()
    .catch(() => {});
  const ticket = await inspect(page);
  offered.set(page, ticket);
  const names = await ticket.evaluate((t) => t.names);
  return names.length <= 32 ? names.filter(validDetailsName) : [];
}
export async function openSiteDetails(
  page: Page,
  name: string,
  authorize: () => void,
): Promise<void> {
  if (!validDetailsName(name)) throw unavailable();
  authorize();
  const url = page.url();
  const last = opened.get(page);
  opened.delete(page);
  await last?.ticket.dispose().catch(() => {});
  const ticket = offered.get(page) ?? (await inspect(page));
  offered.delete(page);
  let handle: ElementHandle | null = null;
  try {
    handle = (
      await ticket.evaluateHandle((state, requested) => state.choose(requested), name)
    ).asElement() as ElementHandle | null;
    if (!handle) throw unavailable();
    const check = async () => {
      authorize();
      if (page.url() !== url || !(await ticket.evaluate((t) => t.ready() && t.names.length <= 32)))
        throw unavailable();
    };
    await check();
    await handle.click({ trial: true, timeout: 1600 });
    await check();
    await ticket.evaluate((t) => t.arm());
    let expanded = false;
    try {
      authorize();
      await handle.click({ timeout: 1600 });
      authorize();
    } finally {
      expanded = await ticket.evaluate((t) => t.finish()).catch(() => false);
    }
    if (!expanded || page.url() !== url) throw unavailable();
    authorize();
    opened.set(page, { ticket, name, url });
  } catch (error) {
    await ticket.dispose().catch(() => {});
    throw error instanceof Fault ? error : unavailable();
  } finally {
    await handle?.dispose().catch(() => {});
  }
}

export async function detailFields(page: Page, name: string): Promise<DetailField[]> {
  const binding = opened.get(page);
  if (!binding || binding.name !== name || binding.url !== page.url()) return [];
  const values = await binding.ticket.evaluate((t) => t.fields()).catch(() => []);
  const rank = ({ field }: DetailField) =>
    /^(?:id|event|index|sequence|revision|version)$/i.test(field.at(-1)!) ? 0 : 1;
  return values
    .filter(validDetailField)
    .sort((a, b) => rank(a) - rank(b) || a.field.length - b.field.length)
    .slice(0, 32);
}
