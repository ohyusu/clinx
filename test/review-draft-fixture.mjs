// Focused DOM semantics for exercising the shipped page and shared draft guards.
// Form membership comes from the actual HTML, including reparenting and readonly fields.
export function reviewDraftDom(context, html, elements, Element, storage) {
  const windowEvents = new Map(),
    documentEvents = new Map(),
    documentCaptures = new Map();
  const matches = (node, selector) =>
    selector.split(',').some((part) => {
      part = part.trim();
      const attribute = part.match(/^(\w+)?\[([^=\]]+)(?:=["']?([^"'\]]+)["']?)?\]$/);
      if (attribute)
        return (
          (!attribute[1] || node.tagName === attribute[1].toUpperCase()) &&
          node.hasAttribute(attribute[2]) &&
          (attribute[3] === undefined || node.getAttribute(attribute[2]) === attribute[3])
        );
      if (part.startsWith('#')) return node.id === part.slice(1);
      if (part.startsWith('.')) return node.classList.contains(part.slice(1));
      return node.tagName === part.toUpperCase();
    });
  Element.prototype.matches = function (selector) {
    return matches(this, selector);
  };
  Element.prototype.hasAttribute = function (name) {
    return this.attributes.has(name);
  };
  Element.prototype.closest = function (selector) {
    for (let node = this; node; node = node.parentElement) if (matches(node, selector)) return node;
    return null;
  };
  Element.prototype.querySelectorAll = function (selector) {
    return this.children.flatMap((child) => [
      ...(matches(child, selector) ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  };
  Element.prototype.querySelector = function (selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  };
  Element.prototype.contains = function (child) {
    return this === child || this.children.some((node) => node.contains(child));
  };
  Object.defineProperty(Element.prototype, 'isConnected', {
    configurable: true,
    get() {
      return this.parentElement ? this.parentElement.isConnected : this.rootAttached === true;
    },
  });
  Element.prototype.showModal = function () {
    this.open = true;
  };
  Element.prototype.close = function () {
    this.open = false;
  };
  const body = new Element('body'),
    head = new Element('head');
  body.rootAttached = head.rootAttached = true;
  const markup = html.slice(html.search(/<body\b/i)).split(/<script\b/i)[0];
  const stack = [body],
    voidTags = new Set([
      'area',
      'base',
      'br',
      'col',
      'embed',
      'hr',
      'img',
      'input',
      'link',
      'meta',
      'param',
      'source',
      'track',
      'wbr',
    ]);
  for (const match of markup.matchAll(/<(\/?)([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    const tag = match[2].toLowerCase();
    if (tag === 'body') continue;
    if (match[1]) {
      const index = stack.findLastIndex((node) => node.tagName === tag.toUpperCase());
      if (index > 0) stack.length = index;
      continue;
    }
    const attributes = new Map(
      [...match[3].matchAll(/([\w:-]+)(?:="([^"]*)"|'([^']*)'|=([^\s"'=<>]+))?/g)].map((item) => [
        item[1],
        item[2] ?? item[3] ?? item[4] ?? '',
      ]),
    );
    const id = attributes.get('id'),
      node = id && elements.has(id) ? elements.get(id) : new Element(tag);
    node.tagName = tag.toUpperCase();
    node.id = id || '';
    if (id) elements.set(id, node);
    for (const [name, value] of attributes) {
      node.setAttribute(name, value);
      if (name.startsWith('data-'))
        node.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] =
          value;
    }
    node.type =
      attributes.get('type') ||
      (tag === 'textarea'
        ? 'textarea'
        : tag === 'select'
          ? 'select-one'
          : tag === 'button'
            ? 'submit'
            : 'text');
    node.value = attributes.get('value') || '';
    node.readOnly = attributes.has('readonly');
    node.hidden = attributes.has('hidden');
    node.disabled = attributes.has('disabled');
    node.checked = attributes.has('checked');
    for (const name of (attributes.get('class') || '').split(/\s+/))
      if (name) node.classList.add(name);
    stack.at(-1).append(node);
    if (!voidTags.has(tag) && !match[3].endsWith('/')) stack.push(node);
  }
  const add = (events, name, callback) => events.set(name, [...(events.get(name) || []), callback]);
  const document = context.document;
  Object.assign(document, {
    head,
    body,
    readyState: 'complete',
    getElementById: (id) => body.querySelector('#' + id) || head.querySelector('#' + id),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    addEventListener: (name, callback, options) =>
      add(options === true || options?.capture ? documentCaptures : documentEvents, name, callback),
  });
  context.window.addEventListener = (name, callback) => add(windowEvents, name, callback);
  context.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  context.Headers = Headers;
  context.AbortController = AbortController;
  const location = context.location;
  location.origin ||= 'http://127.0.0.1:43210';
  location.search ||= '';
  const params = new URLSearchParams(location.hash.slice(1));
  params.delete('token');
  location.hash = params.size ? '#' + params : '';
  location.href = location.origin + location.pathname + location.search + location.hash;
  storage.set('clinx-review-token', 'f'.repeat(64));
  const replace = context.history.replaceState;
  context.history.replaceState = (...args) => {
    replace(...args);
    const url = new URL(args[2], location.href);
    for (const key of ['href', 'origin', 'pathname', 'search', 'hash']) location[key] = url[key];
  };
  const fetch = context.fetch;
  context.fetch = (path, options) =>
    path === '/api/access'
      ? Promise.resolve({ ok: true, status: 200, json: async () => ({ connected: true }) })
      : fetch(path, options);
  function click(element, init = {}) {
    const event = {
      type: 'click',
      target: element,
      currentTarget: null,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      propagationStopped: false,
      immediatePropagationStopped: false,
      ...init,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      stopImmediatePropagation() {
        this.immediatePropagationStopped = this.propagationStopped = true;
      },
    };
    let captureCount = 0,
      result;
    if (element.isConnected)
      for (const callback of documentCaptures.get('click') || []) {
        event.currentTarget = document;
        captureCount++;
        callback(event);
        if (event.immediatePropagationStopped) break;
      }
    if (!event.propagationStopped) {
      event.currentTarget = element;
      result = element.onclick?.(event);
      if (result === false) event.preventDefault();
      if (!event.immediatePropagationStopped) element.listeners.get('click')?.(event);
    }
    if (element.isConnected && !event.propagationStopped)
      for (const callback of documentEvents.get('click') || []) {
        event.currentTarget = document;
        callback(event);
        if (event.immediatePropagationStopped) break;
      }
    event.currentTarget = null;
    return { event, result, captureCount };
  }
  Element.prototype.click = function () {
    return click(this).result;
  };
  return {
    click,
    input(element, value) {
      element.value = value;
      const event = { type: 'input', target: element };
      for (const callback of documentCaptures.get('input') || []) callback(event);
      element.oninput?.(event);
      element.listeners.get('input')?.(event);
      for (const callback of documentEvents.get('input') || []) callback(event);
    },
    beforeunload() {
      const event = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      for (const callback of windowEvents.get('beforeunload') || []) callback(event);
      return event;
    },
  };
}
