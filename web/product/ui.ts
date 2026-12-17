export type Mode = 'local' | 'team';
export interface ViewContext {
  mode: Mode;
  route: string[];
  query: URLSearchParams;
  content: HTMLElement;
  signal: AbortSignal;
  navigate: (href: string) => void;
  refresh: () => void;
}

let accessToken = '';
let storageNamespace = 'anonymous';
export const mode: Mode = document.documentElement.dataset.mode === 'team' ? 'team' : 'local';

export function setAccessToken(value: string): void {
  accessToken = value.trim();
  // This is a local storage partition, never an authentication decision.
  let partition = 2166136261;
  for (const character of accessToken)
    partition = Math.imul(partition ^ character.charCodeAt(0), 16777619);
  storageNamespace = `${mode}:${(partition >>> 0).toString(36)}`;
  try {
    sessionStorage.setItem(`clinx-product-${mode}-access`, accessToken);
    if (mode === 'local') sessionStorage.setItem('clinx-review-token', accessToken);
    if (mode === 'team') sessionStorage.setItem('clinx-team-token', accessToken);
  } catch {
    /* The in-memory session remains usable. */
  }
}

export function initialAccessToken(): string {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (mode === 'team' && hash.get('session') === '1') {
    setAccessToken('');
    hash.delete('session');
    history.replaceState(
      history.state,
      '',
      location.pathname + location.search + (hash.size ? '#' + hash : ''),
    );
    return '';
  }
  let value = hash.get('token') || '';
  try {
    value ||= sessionStorage.getItem(`clinx-product-${mode}-access`) || '';
    if (mode === 'local') value ||= sessionStorage.getItem('clinx-review-token') || '';
    if (mode === 'team') value ||= sessionStorage.getItem('clinx-team-token') || '';
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
  if (hash.has('token')) {
    hash.delete('token');
    history.replaceState(
      history.state,
      '',
      location.pathname + location.search + (hash.size ? '#' + hash : ''),
    );
  }
  if (value) setAccessToken(value);
  return value;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly data: any,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  if (new URL(path, location.origin).origin !== location.origin)
    throw new ApiError('请求不属于当前服务。', 400, { notRecorded: true });
  const headers = new Headers(options.headers);
  if (accessToken && !headers.has('Authorization'))
    headers.set('Authorization', `Bearer ${accessToken}`);
  headers.set('Accept', 'application/json');
  if (options.body !== undefined && !headers.has('Content-Type'))
    headers.set('Content-Type', 'application/json');
  let response: Response;
  try {
    response = await fetch(path, {
      ...options,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('连接暂时不可用。请检查服务后核对这次操作的结果。', 0, {
      cause: String(error),
    });
  }
  const text = await response.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError('服务返回了无法读取的内容，请稍后重试。', response.status, null);
  }
  if (!response.ok) {
    const detail = data?.error?.message || data?.error?.error || data?.error || data?.message;
    const fallback =
      response.status === 401
        ? '当前连接已失效，请重新打开有权限的入口。'
        : response.status === 403
          ? '当前身份没有此操作权限。'
          : response.status === 409
            ? '内容已经变化，请查看最新版本；你的输入仍然保留。'
            : '操作未完成，请重试。';
    const localized =
      typeof detail === 'string' && /[\u3400-\u9fff]/.test(detail)
        ? detail
        : typeof detail === 'string' && /busy/i.test(detail)
          ? '当前请求较多，请稍后重新读取。'
          : typeof detail === 'string' &&
              /configuration.*(absent|missing|not found)|no .*configuration/i.test(detail)
            ? '还没有连接工程，请先在连接与设置中接入代码。'
            : fallback;
    throw new ApiError(localized, response.status, data);
  }
  return data as T;
}

export async function readBytes(path: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const target = new URL(path, location.origin);
  if (target.origin !== location.origin || target.username || target.password)
    throw new ApiError('文件不属于当前服务。', 400, { notRecorded: true });
  const headers = new Headers();
  if (accessToken) headers.set('Authorization', 'Bearer ' + accessToken);
  let response: Response;
  try {
    response = await fetch(target.href, {
      headers,
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError('文件暂时无法读取，请重试。', 0, null);
  }
  if (!response.ok)
    throw new ApiError(
      response.status === 401
        ? '当前连接已失效，请重新打开有权限的入口。'
        : response.status === 403
          ? '当前身份没有读取此文件的权限。'
          : '文件暂时无法读取，请重试。',
      response.status,
      null,
    );
  const length = Number(response.headers.get('content-length'));
  if (length > 32 * 1024 * 1024)
    throw new ApiError('文件超过在线阅读大小，请下载后打开。', 413, null);
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 32 * 1024 * 1024) {
        await reader.cancel();
        throw new ApiError('文件超过在线阅读大小，请下载后打开。', 413, null);
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes.buffer;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, unknown> | null = null,
  ...children: any[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on') && typeof value === 'function')
      node.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    else if (name === 'className') node.className = String(value);
    else if (
      [
        'value',
        'checked',
        'disabled',
        'selected',
        'readOnly',
        'required',
        'multiple',
        'hidden',
      ].includes(name)
    )
      (node as any)[name] = value;
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  const append = (child: any) => {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(append);
      return;
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  };
  children.forEach(append);
  return node;
}

export function button(
  label: string,
  onClick: () => void | Promise<void>,
  className = 'button secondary',
): HTMLButtonElement {
  return el(
    'button',
    {
      type: 'button',
      className,
      onclick: async () => {
        try {
          await onClick();
        } catch (error) {
          notify(errorMessage(error), 'error');
        }
      },
    },
    label,
  );
}

export function safeUrl(value: string): string | null {
  try {
    const parsed = new URL(value, location.origin);
    if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password)
      return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export function link(label: string, href: string, className = ''): HTMLAnchorElement {
  const safe = safeUrl(href);
  const node = el(
    'a',
    {
      className,
      href: safe || '#',
      ...(safe && new URL(safe).origin !== location.origin
        ? { target: '_blank', rel: 'noopener noreferrer' }
        : {}),
    },
    label,
  );
  if (!safe) node.setAttribute('aria-disabled', 'true');
  return node;
}

export function workReturnHref(fallback: string): string {
  const value = history.state?.clinxReturnTo;
  if (typeof value !== 'string') return fallback;
  try {
    const target = new URL(value, location.origin);
    if (
      target.origin === location.origin &&
      /^\/app(?:\/(?:work|projects(?:\/[a-f0-9-]{36})?|team\/(?:requirements|work)))?\/?$/.test(
        target.pathname,
      )
    )
      return target.pathname + target.search;
  } catch {
    /* A missing list origin falls back to the current project's list. */
  }
  return fallback;
}

export function badge(
  text: string,
  tone: 'neutral' | 'blue' | 'green' | 'amber' | 'red' = 'neutral',
): HTMLElement {
  return el(
    'span',
    { className: `badge ${tone}` },
    el('span', { className: 'status-dot', 'aria-hidden': 'true' }),
    text,
  );
}

export function pageHeader(title: string, description = '', actions: Node[] = []): HTMLElement {
  return el(
    'header',
    { className: 'page-heading' },
    el(
      'div',
      {},
      el('h1', {}, title),
      description ? el('p', { className: 'muted' }, description) : null,
    ),
    el('div', { className: 'actions' }, actions),
  );
}

export function emptyState(title: string, description: string, action?: Node): HTMLElement {
  return el(
    'section',
    { className: 'empty' },
    el('div', { className: 'empty-symbol' }, icon('folder')),
    el('h2', {}, title),
    el('p', {}, description),
    action || null,
  );
}

export function field(label: string, control: HTMLElement, help?: string): HTMLElement {
  const id = control.id || 'field-' + requestId();
  control.id = id;
  if (!control.classList.length) control.className = 'input';
  return el(
    'div',
    { className: 'field' },
    el('label', { for: id }, label),
    control,
    help ? el('small', { className: 'muted' }, help) : null,
  );
}

export function openDialog(title: string): {
  dialog: HTMLDialogElement;
  body: HTMLElement;
  footer: HTMLElement;
  close: () => void;
} {
  const body = el('div', { className: 'dialog-body stack' });
  const footer = el('div', { className: 'dialog-footer actions' });
  const headingId = 'dialog-' + requestId();
  const dialog = el(
    'dialog',
    { className: 'dialog', 'aria-labelledby': headingId },
    el(
      'div',
      { className: 'dialog-heading' },
      el('h2', { id: headingId }, title),
      button('关闭', () => close(), 'button quiet'),
    ),
    body,
    footer,
  );
  const previous = document.activeElement as HTMLElement | null;
  const close = () => {
    dialog.close();
  };
  dialog.addEventListener(
    'close',
    () => {
      dialog.remove();
      previous?.focus();
    },
    { once: true },
  );
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, body, footer, close };
}

export function notify(message: string, tone: 'success' | 'error' | 'info' = 'info'): void {
  const host = document.getElementById('notifications');
  if (!host) return;
  const item = el(
    'div',
    { className: `toast ${tone}`, role: tone === 'error' ? 'alert' : 'status' },
    el('span', {}, message),
  );
  item.append(button('关闭', () => item.remove(), 'button quiet small'));
  host.append(item);
  if (tone !== 'error') setTimeout(() => item.remove(), 6500);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作未完成，请稍后重试。';
}
export function formatDate(value?: string): string {
  if (!value) return '—';
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return '—';
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(time);
}
export function requestId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return crypto.randomUUID();
  if (typeof globalThis.crypto?.getRandomValues !== 'function')
    throw new Error(
      '浏览器无法创建安全的提交编号，输入仍保留，请保留本页内容后换用受支持的浏览器。',
    );
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

// All pages share this synchronous IDB readwrite boundary for local draft
// comparison and mutation. Network requests stay outside the transaction.
export function coordinateDraft<T>(
  key: string,
  action: () => T,
  unavailableMessage: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const unavailable = () => new Error(unavailableMessage);
    if (!globalThis.indexedDB) {
      reject(unavailable());
      return;
    }
    let settled = false;
    const fail = (error: unknown) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    };
    const opening = indexedDB.open('clinx-product-feedback-coordination', 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore('drafts');
    opening.onerror = () => fail(unavailable());
    opening.onblocked = () => fail(unavailable());
    opening.onsuccess = () => {
      const database = opening.result;
      if (settled) {
        database.close();
        return;
      }
      database.onversionchange = () => database.close();
      let transaction: IDBTransaction;
      try {
        transaction = database.transaction('drafts', 'readwrite');
      } catch (error) {
        database.close();
        fail(error);
        return;
      }
      let value: T;
      let actionError: unknown;
      transaction.oncomplete = () => {
        database.close();
        if (!settled) {
          settled = true;
          resolve(value);
        }
      };
      transaction.onabort = () => {
        database.close();
        fail(actionError || unavailable());
      };
      transaction.objectStore('drafts').get(key).onsuccess = () => {
        try {
          value = action();
        } catch (error) {
          actionError = error;
          transaction.abort();
        }
      };
    };
  });
}

export function readDrafts<T = any>(prefix: string): Array<{ key: string; value: T }> {
  const partition = 'clinx-product:' + storageNamespace + ':';
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(partition + prefix))
      .map((key) => ({
        key: key.slice(partition.length),
        value: readDraft<T>(key.slice(partition.length)),
      }))
      .filter((entry): entry is { key: string; value: T } => entry.value !== null);
  } catch {
    return [];
  }
}

export function saveDraft(key: string, value: unknown): void {
  try {
    localStorage.setItem(`clinx-product:${storageNamespace}:${key}`, JSON.stringify(value));
  } catch {
    notify('浏览器无法保存本机草稿，请保留当前页面。', 'error');
  }
}
export function readDraft<T = any>(key: string): T | null {
  try {
    const value = localStorage.getItem(`clinx-product:${storageNamespace}:${key}`);
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
}
export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(`clinx-product:${storageNamespace}:${key}`);
  } catch {
    /* No remote state is changed. */
  }
}

export function setDraftIdentity(value: string): void {
  const previous = storageNamespace;
  storageNamespace = `${mode}:identity:${value}`;
  try {
    const prefix = `clinx-product:${previous}:`;
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      const destination = `clinx-product:${storageNamespace}:${key.slice(prefix.length)}`;
      if (localStorage.getItem(destination) === null)
        localStorage.setItem(destination, localStorage.getItem(key)!);
    }
  } catch {
    /* Current drafts remain available in the authenticated identity partition. */
  }
}

export async function download(path: string, filename: string): Promise<void> {
  if (new URL(path, location.origin).origin !== location.origin)
    throw new ApiError('文件不属于当前服务。', 400, null);
  const response = await fetch(path, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    credentials: 'same-origin',
    cache: 'no-store',
  });
  if (!response.ok)
    throw new ApiError('文件当前无法下载，请刷新后重新选择这一版。', response.status, null);
  const url = URL.createObjectURL(await response.blob());
  const anchor = el('a', { href: url, download: filename });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const paths: Record<string, string[]> = {
  spark: ['M12 3 14.7 9.3 21 12 14.7 14.7 12 21 9.3 14.7 3 12 9.3 9.3Z', 'M20 2v4M18 4h4'],
  sun: [
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    'M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  ],
  moon: ['M20.5 13.5A8.5 8.5 0 0 1 10.5 3a9 9 0 1 0 10 10.5Z'],
  menu: ['M4 6h16M4 12h16M4 18h16'],

  home: ['M3 10 12 3l9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z'],
  folder: ['M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'],
  grid: ['M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z'],
  list: ['M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'],
  book: ['M4 3h14a2 2 0 0 1 2 2v16H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM3 17h17M7 7h9M7 11h7'],
  team: [
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M16 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-3.87',
    'M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  ],
  search: ['M21 21l-5-5', 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z'],
  plus: ['M12 5v14M5 12h14'],
  arrow: ['M5 12h14m-5-5 5 5-5 5'],
  back: ['M19 12H5m5-5-5 5 5 5'],
  chevron: ['m9 5 7 7-7 7'],
  down: ['m6 9 6 6 6-6'],
  check: ['m5 12 4 4L19 6'],
  code: ['m8 5-7 7 7 7m8-14 7 7-7 7m-3-16-2 18'],
  file: ['M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M8 13h8M8 17h6'],
  link: [
    'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2',
  ],
  external: ['M14 3h7v7M10 14 21 3M21 14v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h6'],
  activity: ['M3 12h4l3-8 4 16 3-8h4'],
  settings: [
    'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8',
    'm9 3-1 3-3 1-2 3 2 3-1 3 3 2 3-1 3 2 3-2 3-1v-4l2-3-2-3-3-1-1-3Z',
  ],
  clock: ['M12 8v5l3 2', 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z'],
  comment: ['M21 11a8 8 0 0 1-8 8H6l-4 3V10a8 8 0 0 1 8-8h3a8 8 0 0 1 8 8Z'],
  refresh: ['M20 8a9 9 0 0 0-15-3L2 8m0-5v5h5M4 16a9 9 0 0 0 15 3l3-3m0 5v-5h-5'],
};

export function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, value] of Object.entries({
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '1.65',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    class: 'icon',
  }))
    svg.setAttribute(key, value);
  for (const data of paths[name] || paths.file!) {
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', data);
    svg.append(path);
  }
  return svg;
}

export function renderTextDocument(text: string): HTMLElement {
  const result = el('article', { className: 'prose' });
  let code: string[] | null = null;
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) result.append(el('p', {}, paragraph.join('\n')));
    paragraph = [];
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      flush();
      if (code) {
        result.append(el('pre', {}, el('code', {}, code.join('\n'))));
        code = null;
      } else code = [];
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      result.append(el(('h' + Math.min(heading[1]!.length + 1, 4)) as 'h2', {}, heading[2]));
    } else if (/^[-*]\s/.test(line)) {
      flush();
      result.append(el('p', { className: 'list-line' }, '• ', line.slice(2)));
    } else if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  if (code) result.append(el('pre', {}, el('code', {}, code.join('\n'))));
  return result;
}
