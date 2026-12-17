import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workbenchClientScript } from '../dist/review-workbench-client.js';

function runPalette(options = {}) {
  const elements = new Map();
  const documentEvents = {};
  const listeners = new Map();
  const windowEvents = {};
  let sequence = 0;
  const make = (id, initial = {}) => {
    const element = {
      id,
      hidden: initial.hidden || false,
      disabled: initial.disabled || false,
      parentElement: initial.parentElement || null,
      open: false,
      value: '',
      textContent: initial.textContent || '',
      href: initial.href,
      className: initial.className || '',
      classList: {
        contains(name) {
          return element.className.split(/\s+/).includes(name);
        },
        toggle() {},
      },
      dataset: {},
      children: [],
      addEventListener(name, handler) {
        listeners.set(id + ':' + name, handler);
      },
      dispatch(name, event = {}) {
        listeners.get(id + ':' + name)?.({ target: element, ...event });
      },
      append(...nodes) {
        element.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        element.children = [...nodes];
      },
      setAttribute(name, value) {
        element[name] = value;
      },
      getAttribute(name) {
        return name === 'href' ? element.href : initial.attributes?.[name];
      },
      hasAttribute(name) {
        return Object.hasOwn(initial.attributes || {}, name);
      },
      removeAttribute(name) {
        delete element[name];
      },
      click() {
        if (initial.onclick) initial.onclick();
        else if (element.href) location.assign(element.href);
      },
      closest(selector) {
        if (selector.startsWith('#'))
          for (let node = element; node; node = node.parentElement)
            if (node.id === selector.slice(1)) return node;
        return null;
      },
      querySelector(selector) {
        return selector === 'strong' && initial.strongText !== undefined
          ? { textContent: initial.strongText }
          : null;
      },
      focus() {
        document.activeElement = element;
      },
      scrollIntoView() {},
      showModal() {
        element.open = true;
      },
      close() {
        element.open = false;
      },
    };
    elements.set(id, element);
    return element;
  };
  const open = make('wb-command-open');
  const dialog = make('wb-command-dialog');
  const close = make('wb-command-close');
  const search = make('wb-command-search');
  const list = make('wb-command-list');
  make('wb-command-status');
  make('wb-unsaved');
  make('wb-discard-dialog');
  make('wb-keep-editing');
  make('wb-replace-draft');
  const anchors = [
    make('home-next-action', { href: '/tasks/example/results', textContent: 'Review the result' }),
    make('nav-ai', {
      href: '/tasks/example/work',
      textContent: 'AI work',
      className: 'wb-nav-item',
    }),
    make('nav-results', {
      href: '/tasks/example/results',
      textContent: 'Review results',
      className: 'wb-nav-item',
    }),
    make('evidence', { href: '/tasks/example/observations', textContent: 'Evidence' }),
  ];
  for (const [id, initial] of options.anchors || []) anchors.push(make(id, initial));
  const field = { id: 'draft', type: 'text', value: 'Original', hasAttribute: () => false };
  const form = { id: 'draft-form', dataset: {}, querySelectorAll: () => [field] };
  const location = {
    href: 'http://localhost/tasks/example/work',
    origin: 'http://localhost',
    pathname: '/tasks/example/work',
    search: '',
    hash: '',
    assignments: [],
    unloadPrompts: 0,
    nativeAccept: false,
    assign(value) {
      let prevented = false;
      windowEvents.beforeunload?.({
        preventDefault() {
          prevented = true;
        },
      });
      if (prevented) this.unloadPrompts++;
      if (!prevented || this.nativeAccept) this.assignments.push(value);
    },
    reload() {},
  };
  const window = {
    addEventListener(name, fn) {
      windowEvents[name] = fn;
    },
    clinxDraft: { dirty: () => false },
  };
  const document = {
    activeElement: null,
    documentElement: { lang: 'en' },
    readyState: 'complete',
    getElementById(id) {
      return elements.get(id) || null;
    },
    querySelectorAll(selector) {
      if (selector === 'a[href]') return anchors;
      if (selector === 'form[data-track-draft]') return options.draft ? [form] : [];
      return [];
    },
    createElement(tag) {
      return make('created-' + tag + '-' + ++sequence, { textContent: '' });
    },
    addEventListener(name, handler) {
      documentEvents[name] = handler;
    },
  };
  const context = vm.createContext({
    URL,
    URLSearchParams,
    location,
    window,
    document,
    sessionStorage: { getItem: () => null, setItem() {} },
    MutationObserver: class {
      observe() {}
    },
  });
  vm.runInContext(workbenchClientScript, context);
  return {
    elements,
    listeners,
    documentEvents,
    windowEvents,
    location,
    open,
    dialog,
    close,
    search,
    list,
    field,
    document,
  };
}

test('command palette collects current routes, filters them, and opens a selected destination', () => {
  const c = runPalette();
  c.open.dispatch('click');
  assert.equal(c.dialog.open, true);
  assert.equal(c.search.value, '');
  assert.deepEqual(
    c.list.children.map((item) => item.children[0].textContent),
    ['Review the result', 'AI work', 'Evidence'],
  );

  c.search.value = 'evidence';
  c.search.dispatch('input');
  assert.deepEqual(
    c.list.children.map((item) => item.children[0].textContent),
    ['Evidence'],
  );
  c.list.children[0].dispatch('click');
  assert.deepEqual(c.location.assignments, ['/tasks/example/observations']);
  assert.equal(c.dialog.open, false);
});

test('command palette responds to Ctrl-K and Escape without changing the current route', () => {
  const c = runPalette();
  let prevented = false;
  c.documentEvents.keydown({
    ctrlKey: true,
    metaKey: false,
    key: 'k',
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(c.dialog.open, true);
  c.documentEvents.keydown({
    key: 'Escape',
    preventDefault() {},
  });
  assert.equal(c.dialog.open, false);
  assert.deepEqual(c.location.assignments, []);
});

test('palette excludes unavailable actions and credential URLs but includes collapsed navigation', () => {
  const c = runPalette({
    anchors: [
      ['hidden', { href: '/hidden', textContent: 'Hidden', hidden: true }],
      [
        'hidden-parent',
        { href: '/parent', textContent: 'Parent hidden', parentElement: { hidden: true } },
      ],
      [
        'disabled',
        { href: '/disabled', textContent: 'Disabled', attributes: { 'aria-disabled': 'true' } },
      ],
      ['private-link', { href: '/results#token=private', textContent: 'Token route' }],
      ['query-secret', { href: '/results?access_token=private', textContent: 'Secret route' }],
      ['external', { href: 'https://outside.example/', textContent: 'External' }],
      ['credential', { href: 'http://user:password@localhost/a', textContent: 'Credential' }],
      ['long-text', { href: '/long', textContent: 'Long evidence '.repeat(40) }],
      [
        'collapsed',
        {
          href: '/tasks/example/plan',
          textContent: 'Acceptance plan',
          parentElement: { tagName: 'DETAILS', open: false },
        },
      ],
    ],
  });
  c.open.dispatch('click');
  assert.deepEqual(
    c.list.children.map((item) => item.children[0].textContent),
    ['Review the result', 'AI work', 'Acceptance plan', 'Evidence'],
  );
});

test('palette keeps readable statistic links and activity entry without indexing numeric labels or activity rows', () => {
  const activityList = { id: 'home-activity-list' };
  const c = runPalette({
    anchors: [
      [
        'stat-count',
        { href: '/tasks/example/issues', textContent: '0 Open issues', strongText: '0' },
      ],
      [
        'stat-scenarios',
        {
          href: '/tasks/example/scenarios',
          textContent: '11 Business scenarios',
          strongText: '11',
        },
      ],
      ['plain-number', { href: '/number-only', textContent: '12', strongText: '12' }],
      [
        'number-label',
        {
          href: '/numeric-label',
          textContent: 'Unreadable number label',
          attributes: { 'aria-label': '0' },
        },
      ],
      [
        'named-stat',
        {
          href: '/tasks/example/observations?filter=recent',
          textContent: '5 Recent observations',
          strongText: '5',
          attributes: { 'aria-label': 'Recent observations' },
        },
      ],
      [
        'activity-summary',
        {
          href: '/tasks/example/work#operation=earlier',
          textContent: 'Earlier work summary',
          parentElement: { parentElement: activityList },
        },
      ],
      ['activity-entry', { href: '#home-activity', textContent: 'Activity history' }],
    ],
  });
  c.open.dispatch('click');
  const labels = c.list.children.map((item) => item.children[0].textContent);
  for (const expected of [
    '0 Open issues',
    '11 Business scenarios',
    'Recent observations',
    'Activity history',
  ])
    assert.ok(labels.includes(expected), expected);
  for (const omitted of ['0', '11', '12', 'Unreadable number label', 'Earlier work summary'])
    assert.ok(!labels.includes(omitted), omitted);
  c.search.value = 'Business scenarios';
  c.search.dispatch('input');
  c.list.children[0].dispatch('click');
  assert.deepEqual(c.location.assignments, ['/tasks/example/scenarios']);
});

test('one arrow event advances one option, updates active descendant, and Enter reuses the original action', () => {
  let opened = 0;
  const c = runPalette({
    anchors: [
      ['handoff', { href: '#home-handoff', textContent: 'Saved handoff', onclick: () => opened++ }],
    ],
  });
  c.open.dispatch('click');
  const press = (key) => c.documentEvents.keydown({ key, preventDefault() {} });
  assert.equal(c.search['aria-activedescendant'], 'wb-command-option-0');
  press('ArrowDown');
  assert.equal(c.search['aria-activedescendant'], 'wb-command-option-1');
  assert.equal(c.list.children[1]['aria-selected'], 'true');
  assert.equal(c.list.children[1].tabIndex, -1);
  c.search.value = 'Saved handoff';
  c.search.dispatch('input');
  press('Enter');
  assert.equal(opened, 1);
  assert.deepEqual(c.location.assignments, []);
  assert.equal(c.dialog.open, false);
});

test('a dirty draft retains one native leave guard for cross-page navigation', () => {
  const c = runPalette({ draft: true });
  c.field.value = 'Unsubmitted changes';
  c.open.dispatch('click');
  c.list.children[0].dispatch('click');
  assert.equal(c.dialog.open, false);
  assert.equal(
    c.elements.get('wb-discard-dialog').open,
    false,
    'Do not ask a second custom question',
  );
  assert.equal(c.location.unloadPrompts, 1);
  assert.deepEqual(c.location.assignments, [], 'Native cancellation retains the current page');
  assert.equal(c.field.value, 'Unsubmitted changes');
  c.location.nativeAccept = true;
  c.open.dispatch('click');
  c.list.children[0].dispatch('click');
  assert.equal(c.location.unloadPrompts, 2, 'Exactly one leave prompt for each navigation attempt');
  assert.deepEqual(c.location.assignments, ['/tasks/example/results']);
  assert.equal(c.field.value, 'Unsubmitted changes');
});

test('same-page actions preserve their original handler without adding a draft replacement question', () => {
  let opened = 0;
  const c = runPalette({
    draft: true,
    anchors: [
      ['handoff', { href: '#home-handoff', textContent: 'Saved handoff', onclick: () => opened++ }],
    ],
  });
  c.field.value = 'Unsubmitted changes';
  c.open.dispatch('click');
  c.search.value = 'Saved handoff';
  c.search.dispatch('input');
  c.list.children[0].dispatch('click');
  assert.equal(opened, 1);
  assert.equal(c.elements.get('wb-discard-dialog').open, false);
  assert.equal(c.location.unloadPrompts, 0);
  assert.equal(c.field.value, 'Unsubmitted changes');
});

test('Escape restores the previously focused element and empty filtering clears active descendant', () => {
  const c = runPalette();
  c.close.focus();
  c.open.dispatch('click');
  c.search.value = 'no such result';
  c.search.dispatch('input');
  assert.equal(c.search['aria-activedescendant'], undefined);
  c.documentEvents.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(c.document.activeElement, c.close);
  assert.equal(c.search['aria-expanded'], 'false');
});
