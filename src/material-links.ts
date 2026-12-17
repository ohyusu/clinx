import { Marked } from 'marked';
import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
  type TreeAdapter,
} from 'parse5';

export type MaterialLink = {
  kind: 'image' | 'attachment' | 'reference';
  target: string;
  attribute: string;
  ordinal: number;
};
export type MaterialLinkIssue = { code: string; message: string };
export type MaterialLinkOptions = { maxLinks?: number; maxNodes?: number };
export type MaterialLinkResult = {
  links: MaterialLink[];
  issues: MaterialLinkIssue[];
  truncated: boolean;
  inspectedNodes: number;
  coverage: 'static-supported-links-only';
};

// An unrendered template is not a local asset, even when its delimiters are
// URL-encoded. Decode only one layer of delimiter bytes, as file URL resolution
// does, without requiring every other percent escape to be well-formed UTF-8.
const templateDelimiter = /\{\{|\{%|<%|\$\{|\{[A-Za-z_$][^{}]*\}/;
export const hasMaterialTemplateSyntax = (target: string) =>
  templateDelimiter.test(
    target.replace(/%(?:7b|7d|25|3c|24)/gi, (escape) =>
      String.fromCharCode(Number.parseInt(escape.slice(1), 16)),
    ),
  );

const MAX_LINKS = 128;
const MAX_NODES = 20_000;
const attachmentExtension =
  /\.(?:pdf|psd|fig|sketch|xd|ai|zip|tar|gz|bz2|7z|rar|docx?|pptx?|xlsx?|csv|json|ya?ml|txt|md|markdown|html?|svg|png|jpe?g|gif|webp|avif|bmp|tiff?|ico|heic|mp3|mp4|m4a|wav|mov|webm|woff2?|ttf|otf|apk|ipa|aab|dmg)$/i;
// A URL may encode the dot in a file suffix. Decode only %2E for kind
// classification: decoding an entire URL here could change path separators
// or give malformed escape sequences a guessed local identity.
const hasAttachmentExtension = (target: string) =>
  attachmentExtension.test(target.trim().split(/[?#]/, 1)[0]!.replace(/%2e/gi, '.'));

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const dynamicImageAttribute =
  /^(?:data-(?:src|srcset|lazy-src|original)|ng-src(?:set)?|x-bind:src(?:set)?)$/;

class NodeLimit extends Error {}

// Each call owns its Markdown parser and parse5 adapter. Parsing is inert: this
// module has no browser, network, filesystem, plugin, or code evaluation hooks.
// Targets are internal discovery data, not safe URLs or attested file locators.
export function parseMaterialLinks(
  text: string,
  format: 'md' | 'markdown' | 'html' | 'htm',
  options: MaterialLinkOptions = {},
): MaterialLinkResult {
  const maxLinks = options.maxLinks ?? MAX_LINKS;
  const maxNodes = options.maxNodes ?? MAX_NODES;
  if (!Number.isInteger(maxLinks) || maxLinks < 1 || maxLinks > MAX_LINKS)
    throw new Error('Material link limit must be 1..128');
  if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > MAX_NODES)
    throw new Error('Material node limit must be 1..20000');
  const result: MaterialLinkResult = {
    links: [],
    issues: [],
    truncated: false,
    inspectedNodes: 0,
    coverage: 'static-supported-links-only',
  };
  const issueCodes = new Set<string>();
  const issue = (code: string, message: string) => {
    if (!issueCodes.has(code)) {
      issueCodes.add(code);
      result.issues.push({ code, message });
    }
  };
  if (!['md', 'markdown', 'html', 'htm'].includes(format)) {
    issue('unsupported-format', 'This material format is not supported by the static link parser.');
    return result;
  }
  let html: string;
  try {
    html =
      format === 'md' || format === 'markdown'
        ? new Marked({ gfm: true, async: false }).parse(text, { async: false })
        : text;
  } catch {
    issue('markdown-parse-failed', 'Markdown could not be parsed; link coverage is unavailable.');
    return result;
  }

  let createdNodes = 0;
  let document: DefaultTreeAdapterTypes.Document | undefined;
  const countNode = () => {
    if (createdNodes >= maxNodes) throw new NodeLimit();
    createdNodes++;
  };
  // Enforce the allocation budget during parsing as well as traversal. The
  // default adapter's text helpers call its own constructors, so count new text
  // and doctype nodes explicitly instead of only wrapping createElement.
  const adapter: TreeAdapter<DefaultTreeAdapterMap> = {
    ...defaultTreeAdapter,
    createDocument() {
      countNode();
      document = defaultTreeAdapter.createDocument();
      return document;
    },
    createDocumentFragment() {
      countNode();
      return defaultTreeAdapter.createDocumentFragment();
    },
    createElement(...args) {
      countNode();
      return defaultTreeAdapter.createElement(...args);
    },
    createCommentNode(...args) {
      countNode();
      return defaultTreeAdapter.createCommentNode(...args);
    },
    createTextNode(...args) {
      countNode();
      return defaultTreeAdapter.createTextNode(...args);
    },
    insertText(parent, value) {
      const previous = parent.childNodes[parent.childNodes.length - 1];
      if (!previous || !defaultTreeAdapter.isTextNode(previous)) countNode();
      defaultTreeAdapter.insertText(parent, value);
    },
    insertTextBefore(parent, value, reference) {
      const previous = parent.childNodes[parent.childNodes.indexOf(reference) - 1];
      if (!previous || !defaultTreeAdapter.isTextNode(previous)) countNode();
      defaultTreeAdapter.insertTextBefore(parent, value, reference);
    },
    setDocumentType(parent, ...args) {
      if (!parent.childNodes.some((node) => node.nodeName === '#documentType')) countNode();
      defaultTreeAdapter.setDocumentType(parent, ...args);
    },
  };
  try {
    document = parse(html, {
      treeAdapter: adapter,
      scriptingEnabled: true,
      onParseError(error) {
        if (error.code !== 'missing-doctype')
          issue(
            'html-parse-recovery',
            'HTML required parser recovery; static link coverage may be incomplete.',
          );
      },
    });
  } catch (error) {
    if (error instanceof NodeLimit) {
      result.truncated = true;
      issue('node-limit', 'The static material node budget was reached; coverage is partial.');
    } else {
      issue('html-parse-failed', 'HTML could not be parsed; link coverage may be incomplete.');
    }
  }
  if (!document) return result;
  const add = (kind: MaterialLink['kind'], target: string, attribute: string) => {
    if (!target.trim() || target.trim().startsWith('#')) return;
    if (hasMaterialTemplateSyntax(target))
      issue('template-target', 'A link contains template syntax; its rendered target is unknown.');
    if (result.links.length >= maxLinks) {
      result.truncated = true;
      issue('link-limit', 'The static material link budget was reached; coverage is partial.');
      return;
    }
    result.links.push({ kind, target, attribute, ordinal: result.links.length + 1 });
  };
  const pending: DefaultTreeAdapterTypes.Node[] = [document];
  while (pending.length) {
    const node = pending.pop()!;
    if (result.inspectedNodes >= maxNodes) {
      result.truncated = true;
      issue('node-limit', 'The static material node budget was reached; coverage is partial.');
      break;
    }
    result.inspectedNodes++;
    if ('tagName' in node) {
      const tag = node.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript') {
        issue(
          tag === 'style'
            ? 'css-links'
            : tag === 'template'
              ? 'template-content'
              : 'inactive-content',
          tag === 'style'
            ? 'CSS material URLs are not inspected.'
            : tag === 'template'
              ? 'Template contents are not inspected; rendered material links may differ.'
              : 'Script and conditional content are not executed or scanned for material links.',
        );
        continue;
      }
      if (node.namespaceURI !== HTML_NAMESPACE) {
        issue('foreign-content', 'Embedded SVG or other foreign markup links are not inspected.');
        continue;
      }
      const attrs = new Map(node.attrs.map((attr) => [attr.name, attr.value]));
      if (attrs.has('srcset') || attrs.has('imagesrcset'))
        issue(
          'srcset',
          'Responsive image candidates are not fully inspected; srcset is not split.',
        );
      if (/\burl\s*\(|@import/i.test(attrs.get('style') ?? ''))
        issue('css-links', 'CSS material URLs are not inspected.');
      // Unresolved lazy-loading and framework bindings may replace the literal
      // src at runtime. Recognize the common image forms, but do not evaluate
      // them or invent local asset identities.
      if (
        [...attrs.keys()].some(
          (name) =>
            /^(?:v-|:|\[|\*|@)/.test(name) ||
            (['img', 'source', 'picture'].includes(tag) && dynamicImageAttribute.test(name)),
        )
      )
        issue(
          'dynamic-attributes',
          'Dynamic attributes are not evaluated; rendered links may differ.',
        );
      if (tag === 'base' && attrs.has('href'))
        issue('base-url', 'A base URL is declared but not applied to material links.');
      if (attrs.has('srcdoc'))
        issue('embedded-document', 'Embedded document contents are not inspected.');
      const src = attrs.get('src');
      if (src !== undefined) {
        if (tag === 'img' || (tag === 'input' && attrs.get('type')?.toLowerCase() === 'image'))
          add('image', src, tag + '.src');
        else if (tag === 'source') {
          const media =
            /^(?:audio|video)\//i.test(attrs.get('type') ?? '') ||
            ['audio', 'video'].includes(
              node.parentNode && 'tagName' in node.parentNode ? node.parentNode.tagName : '',
            );
          add(media ? 'attachment' : 'image', src, 'source.src');
        } else if (['iframe', 'embed', 'audio', 'video', 'track'].includes(tag))
          add('attachment', src, tag + '.src');
      }
      if (tag === 'object' && attrs.has('data'))
        add('attachment', attrs.get('data')!, 'object.data');
      if (tag === 'video' && attrs.has('poster'))
        add('image', attrs.get('poster')!, 'video.poster');
      if (tag === 'a' && attrs.has('href')) {
        const target = attrs.get('href')!;
        add(
          attrs.has('download') || hasAttachmentExtension(target) ? 'attachment' : 'reference',
          target,
          'a.href',
        );
      }
      if (tag === 'link' && attrs.has('href')) {
        if ((attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('stylesheet'))
          issue('css-links', 'CSS material URLs are not inspected.');
        add('reference', attrs.get('href')!, 'link.href');
      }
    }
    if (issueCodes.has('link-limit')) break;
    if ('childNodes' in node)
      for (let index = node.childNodes.length - 1; index >= 0; index--)
        pending.push(node.childNodes[index]!);
  }
  return result;
}
