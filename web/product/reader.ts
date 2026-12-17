import { el, button, safeUrl, requestId } from './ui.js';

interface DocumentInput {
  name: string;
  mediaType: string;
  bytes: ArrayBuffer;
  signal?: AbortSignal;
}

const previewLimit = 160_000;
const fullTextLimit = 2_000_000;
const allowedHtml = new Set(
  'article section main header footer aside div span p h1 h2 h3 h4 h5 h6 strong b em i u s del ins small mark sub sup blockquote pre code kbd samp ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td hr br details summary figure figcaption time a img'.split(
    ' ',
  ),
);
const discardedHtml = new Set(
  'head title script style link meta base iframe frame frameset object embed applet template noscript form input textarea select option button audio video source track canvas svg math'.split(
    ' ',
  ),
);

function documentLink(label: string, value: string): HTMLElement {
  // Relative resource URLs have no trustworthy base in a standalone artifact.
  if (!/^https?:\/\//i.test(value)) return el('span', {}, label);
  const href = safeUrl(value);
  return href
    ? el('a', { href, target: '_blank', rel: 'noopener noreferrer' }, label)
    : el('span', {}, label);
}

function inline(parent: HTMLElement, text: string, depth = 0): void {
  if (depth > 3) {
    parent.append(document.createTextNode(text));
    return;
  }
  const token =
    /!?\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*/g;
  let offset = 0;
  for (const match of text.matchAll(token)) {
    parent.append(document.createTextNode(text.slice(offset, match.index)));
    if (match[1] !== undefined) {
      parent.append(
        documentLink(match[0].startsWith('!') ? '图片：' + match[1] : match[1], match[2]!),
      );
    } else if (match[3] !== undefined) parent.append(el('code', {}, match[3]));
    else {
      const strong = match[4] ?? match[5];
      const node = el(strong !== undefined ? 'strong' : 'em');
      inline(node, strong ?? match[6]!, depth + 1);
      parent.append(node);
    }
    offset = match.index! + match[0].length;
  }
  parent.append(document.createTextNode(text.slice(offset)));
}

/** Read stored Markdown without executing HTML or loading remote content. */
export function renderMarkdown(text: string): HTMLElement {
  const article = markdown(text);
  for (const table of article.querySelectorAll('table')) {
    const scroll = el('div', {
      className: 'reader-table-scroll',
      tabIndex: 0,
      'aria-label': '表格，可横向滚动',
    });
    table.replaceWith(scroll);
    scroll.append(table);
  }
  return article;
}

function markdown(text: string): HTMLElement {
  const article = el('article', { className: 'reader-prose' });
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let paragraph: string[] = [];
  let list: HTMLUListElement | HTMLOListElement | null = null;
  const flush = () => {
    if (paragraph.length) {
      const p = el('p');
      inline(p, paragraph.join('\n'));
      article.append(p);
      paragraph = [];
    }
    list = null;
  };
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((cell) => cell.trim());
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = /^\s*(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      while (++index < lines.length) {
        const current = lines[index]!;
        if (current.trim().startsWith(fence[1]![0]!.repeat(fence[1]!.length))) break;
        code.push(current);
      }
      article.append(el('pre', {}, el('code', {}, code.join('\n'))));
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      flush();
      const node = el(('h' + heading[1]!.length) as 'h1');
      inline(node, heading[2]!);
      article.append(node);
      continue;
    }
    if (
      line.includes('|') &&
      index + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[index + 1]!)
    ) {
      flush();
      const table = el('table');
      const head = el('tr');
      for (const cell of cells(line)) {
        const th = el('th', { scope: 'col' });
        inline(th, cell);
        head.append(th);
      }
      table.append(el('thead', {}, head));
      const body = el('tbody');
      index++;
      while (
        index + 1 < lines.length &&
        lines[index + 1]!.includes('|') &&
        lines[index + 1]!.trim()
      ) {
        const row = el('tr');
        for (const cell of cells(lines[++index]!)) {
          const td = el('td');
          inline(td, cell);
          row.append(td);
        }
        body.append(row);
      }
      table.append(body);
      article.append(table);
      continue;
    }
    const item = /^\s*(?:([-+*])|(\d+)[.)])\s+(.+)$/.exec(line);
    if (item) {
      if (paragraph.length) flush();
      const tag = item[2] ? 'OL' : 'UL';
      if (!list || list.tagName !== tag) {
        list = item[2] ? el('ol', { start: Number(item[2]) }) : el('ul');
        article.append(list);
      }
      const li = el('li');
      inline(li, item[3]!);
      list.append(li);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      flush();
      const quote = el('blockquote');
      const quoted: string[] = [line.replace(/^\s*>\s?/, '')];
      while (index + 1 < lines.length && /^\s*>/.test(lines[index + 1]!))
        quoted.push(lines[++index]!.replace(/^\s*>\s?/, ''));
      inline(quote, quoted.join('\n'));
      article.append(quote);
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      article.append(el('hr'));
      continue;
    }
    if (!line.trim()) flush();
    else {
      list = null;
      paragraph.push(line);
    }
  }
  flush();
  return article;
}

function staticHtml(text: string): HTMLElement {
  // Template contents stay inert. Only freshly constructed, allowlisted DOM enters the page.
  const template = document.createElement('template');
  template.innerHTML = text;
  const article = el('article', { className: 'reader-prose' });
  const prefix = 'document-' + requestId() + '-';
  const ids = new Map<string, string>();
  let count = 0;
  let truncated = false;
  const anchors = Array.from(template.content.querySelectorAll('[id]')).slice(0, 10_000);
  for (const node of anchors) {
    const id = node.getAttribute('id')!;
    if (id && !ids.has(id)) ids.set(id, prefix + ids.size);
  }
  const copy = (source: Node, destination: HTMLElement, depth: number): void => {
    if (++count > 25_000 || depth > 64) {
      truncated = true;
      return;
    }
    if (source.nodeType === Node.TEXT_NODE) {
      destination.append(document.createTextNode(source.textContent || ''));
      return;
    }
    if (!(source instanceof HTMLElement)) return;
    const tag = source.tagName.toLowerCase();
    if (discardedHtml.has(tag)) return;
    if (!allowedHtml.has(tag)) {
      for (const child of Array.from(source.childNodes)) copy(child, destination, depth + 1);
      return;
    }
    if (tag === 'img') {
      const alt = source.getAttribute('alt') || '图片';
      const src = source.getAttribute('src') || '';
      // Embedded raster images only. No remote requests, SVG, srcset, or event handlers.
      if (
        /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src) &&
        src.length <= 4_000_000
      )
        destination.append(el('img', { src, alt, loading: 'lazy' }));
      else {
        const caption = el('p', { className: 'reader-image-reference' }, '图片引用：');
        caption.append(documentLink(alt, src));
        destination.append(caption);
      }
      return;
    }
    const node = document.createElement(tag);
    const originalId = source.getAttribute('id');
    if (originalId && ids.has(originalId)) node.id = ids.get(originalId)!;
    if (tag === 'a') {
      const href = source.getAttribute('href') || '';
      if (href.startsWith('#')) {
        let id = href.slice(1);
        try {
          id = decodeURIComponent(id);
        } catch {
          /* Preserve the literal anchor. */
        }
        const target = ids.get(id);
        if (target) {
          node.setAttribute('href', '#' + target);
          node.addEventListener('click', (event) => {
            event.preventDefault();
            article
              .querySelector<HTMLElement>('[id="' + target + '"]')
              ?.scrollIntoView({ block: 'start' });
          });
        }
      } else if (/^https?:\/\//i.test(href) && safeUrl(href)) {
        node.setAttribute('href', safeUrl(href)!);
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
    for (const attr of ['colspan', 'rowspan', 'start']) {
      const value = source.getAttribute(attr);
      if (value && /^\d{1,3}$/.test(value)) node.setAttribute(attr, value);
    }
    if (
      (tag === 'th' || tag === 'td') &&
      /^(col|row|colgroup|rowgroup)$/.test(source.getAttribute('scope') || '')
    )
      node.setAttribute('scope', source.getAttribute('scope')!);
    if (tag === 'details' && source.hasAttribute('open')) node.setAttribute('open', '');
    if (source.getAttribute('title'))
      node.setAttribute('title', source.getAttribute('title')!.slice(0, 500));
    destination.append(node);
    for (const child of Array.from(source.childNodes)) copy(child, node, depth + 1);
  };
  for (const child of Array.from(template.content.childNodes)) copy(child, article, 0);
  if (truncated)
    article.append(
      el('p', { className: 'notice' }, '文档结构较长，在线预览已截取；请下载查看完整文件。'),
    );
  return article;
}

function rasterType(bytes: ArrayBuffer): string | null {
  const data = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 16));
  if (data.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => data[i] === v))
    return 'image/png';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
  const head = String.fromCharCode(...data);
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function dataUrl(bytes: ArrayBuffer, mediaType: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => {
      reader.abort();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    reader.onload = () => {
      cleanup();
      resolve(String(reader.result));
    };
    reader.onerror = () => {
      cleanup();
      reject(new Error('图片暂时无法读取，请下载后打开。'));
    };
    reader.onabort = cleanup;
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    reader.readAsDataURL(new Blob([bytes], { type: mediaType }));
  });
}

export async function renderDocument(input: DocumentInput): Promise<HTMLElement> {
  const root = el('section', { className: 'document-reader', 'aria-label': input.name });
  const imageType = rasterType(input.bytes);
  if (imageType) {
    const src = await dataUrl(input.bytes, imageType, input.signal);
    if (input.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    root.append(
      el(
        'figure',
        { className: 'reader-image' },
        el('img', { src, alt: input.name }),
        el('figcaption', {}, input.name),
      ),
    );
    return root;
  }
  const mediaType = input.mediaType.split(';')[0]!.trim().toLowerCase();
  const html = mediaType === 'text/html' || /\.html?$/i.test(input.name);
  const md = mediaType === 'text/markdown' || /\.(md|markdown)$/i.test(input.name);
  const textual =
    html ||
    md ||
    mediaType.startsWith('text/') ||
    /(?:json|xml|javascript|yaml|toml)$/.test(mediaType) ||
    /\.(txt|log|json|csv|tsv|yaml|yml|toml|xml|svg|css|js|ts|py|sh|sql)$/i.test(input.name);
  if (!textual) {
    root.append(
      el('div', { className: 'notice' }, '此文件暂不支持在线阅读，请下载后使用对应应用打开。'),
    );
    return root;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
  } catch {
    root.append(
      el('div', { className: 'notice' }, '文件不是 UTF-8 文本，请下载后使用对应应用打开。'),
    );
    return root;
  }
  if (text.includes('\u0000')) {
    root.append(el('div', { className: 'notice' }, '此文件包含二进制内容，请下载后打开。'));
    return root;
  }
  let source = false;
  let expanded = false;
  const toolbar = el('div', { className: 'reader-toolbar' });
  const content = el('div', { className: 'reader-content' });
  const footer = el('div', { className: 'reader-footer' });
  const draw = () => {
    if (input.signal?.aborted) return;
    const limit = expanded ? fullTextLimit : previewLimit;
    const visible = text.slice(0, limit);
    const body =
      source || (!html && !md)
        ? el('pre', { className: 'reader-source' }, el('code', {}, visible))
        : html
          ? staticHtml(visible)
          : markdown(visible);
    for (const table of Array.from(body.querySelectorAll('table'))) {
      const scroll = el('div', {
        className: 'reader-table-scroll',
        tabindex: 0,
        'aria-label': '表格，可横向滚动',
      });
      table.replaceWith(scroll);
      scroll.append(table);
    }
    content.replaceChildren(body);
    toolbar.replaceChildren();
    if (html || md) {
      const toggle = button(
        source ? '阅读正文' : '查看源码',
        () => {
          source = !source;
          draw();
        },
        'button quiet',
      );
      toggle.setAttribute('aria-pressed', String(source));
      toolbar.append(
        el('span', { className: 'muted' }, html ? '静态文档 · 保留正文结构' : 'Markdown 文档'),
        toggle,
      );
    }
    if (!source) {
      const headings = Array.from(body.querySelectorAll<HTMLElement>('h1,h2,h3'));
      if (headings.length > 3) {
        const list = el('ol');
        for (const heading of headings.slice(0, 80))
          list.append(
            el(
              'li',
              {},
              button(
                heading.textContent || '章节',
                () => heading.scrollIntoView({ block: 'start' }),
                'reader-toc-link',
              ),
            ),
          );
        content.prepend(
          el(
            'details',
            { className: 'reader-toc' },
            el('summary', {}, '目录 · ' + headings.length + ' 节'),
            list,
          ),
        );
      }
    }
    footer.replaceChildren();
    if (text.length > limit) {
      footer.append(
        el(
          'p',
          { className: 'muted' },
          expanded ? '在线阅读已到长度上限，请下载查看完整文件。' : '当前显示文档前段。',
        ),
      );
      if (!expanded)
        footer.append(
          button('继续读取文档', () => {
            expanded = true;
            draw();
          }),
        );
    }
  };
  root.append(toolbar, content, footer);
  draw();
  return root;
}
