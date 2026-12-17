import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { scenariosHtml } from '../dist/review-scenarios-ui.js';
import { contract } from './helpers.mjs';

// Browser-script behavior only; native focus, layout and keyboard need a browser check.
function client({ allowTaskWrites = true, search = '' } = {}) {
  const elements = new Map();
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.parentElement = null;
      this.dataset = {};
      this.attributes = new Map();
      this.listeners = new Map();
      this.value = '';
      this.checked = this.hidden = this.open = this.disabled = false;
      this.className = '';
      this._text = '';
      this.classList = { toggle() {} };
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    set innerHTML(_value) {
      throw new Error('Scenario content must be rendered as literal text');
    }
    append(...values) {
      for (const child of values) {
        child.remove();
        child.parentElement = this;
        this.children.push(child);
      }
    }
    replaceChildren(...values) {
      for (const child of this.children) child.parentElement = null;
      this.children = [];
      this._text = '';
      this.append(...values);
    }
    remove() {
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
      this.parentElement = null;
    }
    matches(selector) {
      if (selector.startsWith('[data-field='))
        return this.dataset.field === selector.match(/"([^"]+)"/)[1];
      if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1));
      if (selector === 'input:checked') return this.tagName === 'INPUT' && this.checked;
      return this.tagName.toLowerCase() === selector;
    }
    querySelectorAll(selector) {
      const parts = selector.split(' ');
      const matches = (element) => {
        if (!element.matches(parts.at(-1))) return false;
        if (parts.length === 1) return true;
        for (
          let parent = element.parentElement;
          parent && parent !== this;
          parent = parent.parentElement
        )
          if (parent.matches(parts[0])) return true;
        return false;
      };
      const descendants = this.children.flatMap((child) => [child, ...child.querySelectorAll('*')]);
      return selector === '*' ? descendants : descendants.filter(matches);
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    addEventListener(name, listener) {
      const listeners = this.listeners.get(name) || [];
      listeners.push(listener);
      this.listeners.set(name, listeners);
    }
    dispatchEvent(event) {
      event.target ||= this;
      for (const listener of this.listeners.get(event.type) || []) listener(event);
      if (event.bubbles) this.parentElement?.dispatchEvent(event);
    }
    focus() {
      this.focused = true;
    }
  }
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, Object.assign(new Element(), { id }));
    return elements.get(id);
  };
  get('scenario-form').append(get('fields'));
  get('fields').append(get('scenarios'));
  let nextId = 0;
  const context = vm.createContext({
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
    },
    location: { pathname: '/tasks/change/scenarios', hash: '', search },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null },
    window: { clinxDraft: { reset() {} } },
    URLSearchParams,
    crypto: { randomUUID: () => String(++nextId) },
    Event: class {
      constructor(type, options = {}) {
        Object.assign(this, { type }, options);
      }
    },
  });
  const source = scenariosHtml('en').match(/<script>([\s\S]*)<\/script>/)[1];
  vm.runInContext(source.slice(source.indexOf('const planTargets=')), context);
  vm.runInContext(
    `loaded=${JSON.stringify({
      allowTaskWrites,
      configDigest: 'config',
      contractDigest: 'contract',
      task: {
        ...contract(),
        scenarios: [],
        obligations: [
          { id: 'behavior', description: 'Requested outcome', claims: ['local'], checks: ['unit'] },
        ],
      },
    })};`,
    context,
  );
  const run = (code) => vm.runInContext(code, context);
  return {
    get,
    run,
    add: (value, existing = true) => run(`addScenario(${JSON.stringify(value)},${existing})`),
    draft: () => JSON.parse(run('JSON.stringify(input())')),
  };
}

const scenario = (id = 'consumer') => ({
  id,
  title: 'Consumer reads the result',
  surfaces: ['web'],
  entry: 'Existing consumer page',
  preconditions: ['Known isolated data'],
  steps: ['Open page', 'Read result'],
  expected: ['Expected result is visible'],
  recovery: 'Close owned session',
  obligations: ['behavior'],
});
const field = (card, name) => card.querySelector('[data-field="' + name + '"]');
const change = (node, value) => {
  node.value = value;
  node.dispatchEvent({ type: 'input', bubbles: true });
};

test('saved scenarios show readable behavior while all editable fields stay behind an explicit edit', () => {
  const c = client();
  c.add(scenario());
  c.add(scenario('second'));
  const [first, second] = c.get('scenarios').children;
  assert.equal(first.open, true);
  assert.equal(second.open, false);
  for (const card of [first, second]) {
    assert.equal(card.querySelector('.scenario-editor').hidden, true);
    assert.equal(card.querySelector('.scenario-readable').hidden, false);
    assert.match(
      card.querySelector('.scenario-readable').textContent,
      /Expected result is visible/,
    );
    assert.match(card.querySelector('.scenario-readable').textContent, /Requested outcome/);
    assert.doesNotMatch(card.querySelector('.scenario-readable').textContent, /Unsaved draft/);
    assert.equal(card.querySelector('.scenario-reference').open, false);
    assert.match(card.querySelector('a').href, /\/results#scenario=/);
  }
  assert.equal(c.get('save-controls').open, false);
  assert.deepEqual(c.draft().scenarios, [scenario(), scenario('second')]);
});

test('editing and returning to the overview keeps the same draft fields and never writes', () => {
  const c = client();
  c.add(scenario());
  const card = c.get('scenarios').children[0],
    editor = card.querySelector('.scenario-editor'),
    readable = card.querySelector('.scenario-readable');
  readable.querySelector('button').onclick();
  assert.equal(editor.hidden, false);
  assert.equal(readable.hidden, true);
  assert.equal(c.get('save-controls').open, true);
  const expected = field(card, 'expected');
  change(expected, '<script>literal expectation</script>\nSecond state');
  editor.querySelector('button').onclick();
  assert.equal(editor.hidden, true);
  assert.equal(readable.hidden, false);
  assert.equal(field(card, 'expected'), expected);
  assert.match(readable.textContent, /Unsaved draft/);
  assert.match(readable.textContent, /AI preparation still use the saved scenario/);
  assert.match(readable.textContent, /<script>literal expectation<\/script>/);
  assert.deepEqual(c.draft().scenarios[0].expected, [
    '<script>literal expectation</script>',
    'Second state',
  ]);
  readable.querySelector('button').onclick();
  assert.equal(field(card, 'expected').value, '<script>literal expectation</script>\nSecond state');
});

test('new and template scenarios open directly for editing but readonly mode cannot expose an editor', () => {
  const c = client();
  c.add(scenario(), false);
  assert.equal(c.get('scenarios').children[0].querySelector('.scenario-editor').hidden, false);
  assert.equal(c.get('scenarios').children[0].querySelector('a'), null);
  c.get('add-scenario').onclick();
  assert.equal(c.get('scenarios').children[1].querySelector('.scenario-editor').hidden, false);
  const readOnly = client({ allowTaskWrites: false });
  readOnly.add(scenario());
  const card = readOnly.get('scenarios').children[0];
  card.querySelector('.scenario-readable').querySelector('button').onclick();
  assert.equal(card.querySelector('.scenario-editor').hidden, true);
  readOnly.get('add-scenario').onclick();
  assert.equal(readOnly.get('scenarios').children.length, 1);
});

test('shared target edits update the readable draft without revealing forms or saving', () => {
  const c = client();
  c.add(scenario());
  c.add(scenario('unselected'));
  const card = c.get('scenarios').children[0];
  card.querySelector('.scenario-select').checked = true;
  card.querySelector('.scenario-reference').open = true;
  for (const [key, value] of Object.entries({
    identity: 'consumer',
    revision: 'build-7',
    environment: 'isolated',
    dataIdentity: 'fixture-2',
  }))
    c.get('bulk-' + key).value = value;
  c.get('bulk-apply').onclick();
  assert.equal(card.querySelector('.scenario-editor').hidden, true);
  assert.equal(card.querySelector('.scenario-reference').open, true);
  assert.match(card.querySelector('.scenario-readable').textContent, /build-7/);
  assert.match(card.querySelector('.scenario-readable').textContent, /Unsaved draft/);
  assert.equal(c.get('save-controls').open, true);
  assert.equal(c.draft().scenarios[1].target, undefined);
  assert.deepEqual(c.draft().scenarios[0].target, {
    identity: 'consumer',
    revision: 'build-7',
    environment: 'isolated',
    dataIdentity: 'fixture-2',
  });
});

test('validation reveals an invalid field in a hidden editor without discarding other drafts', () => {
  const c = client();
  c.add(scenario());
  const card = c.get('scenarios').children[0];
  change(field(card, 'expected'), 'Retained expectation');
  const invalid = field(card, 'entry');
  invalid.value = '';
  for (const listener of c.get('scenario-form').listeners.get('invalid'))
    listener({ target: invalid });
  assert.equal(card.open, true);
  assert.equal(card.querySelector('.scenario-editor').hidden, false);
  assert.equal(field(card, 'expected').value, 'Retained expectation');
});

test('invalid fields in filtered scenarios clear filters and reveal the editor without changing any draft values', () => {
  const c = client();
  c.add({
    ...scenario(),
    target: {
      identity: 'consumer',
      revision: 'build-7',
      environment: 'isolated',
      dataIdentity: 'fixture-2',
    },
  });
  c.add(scenario('second'));
  const card = c.get('scenarios').children[0];
  change(field(card, 'expected'), 'Keep the revised expectation');
  field(card, 'entry').value = '';
  c.get('reason').value = 'Keep the draft reason';
  c.get('scenario-search').value = 'second';
  c.get('surface-filter').value = 'android';
  c.get('gap-filter').checked = true;
  c.get('scenario-search').oninput();
  assert.equal(card.hidden, true);
  const draft = c.draft();
  for (const listener of c.get('scenario-form').listeners.get('invalid'))
    listener({ target: field(card, 'entry') });
  assert.equal(card.hidden, false);
  assert.equal(card.querySelector('.scenario-editor').hidden, false);
  assert.equal(c.get('scenario-search').value, '');
  assert.equal(c.get('surface-filter').value, '');
  assert.equal(c.get('gap-filter').checked, false);
  assert.match(c.get('scenario-count').textContent, /2 \/ 2/);
  assert.match(c.get('message').textContent, /Filters cleared/);
  assert.deepEqual(c.draft(), draft);
});

test('scenario content precedes editing tools and initial filters expand only when relevant', () => {
  const shell = scenariosHtml('en').split('<script>')[0];
  const scenarioList = shell.indexOf('id="scenarios"');
  assert.ok(scenarioList < shell.indexOf('id="bulk-panel"'));
  assert.ok(scenarioList < shell.indexOf('id="reload"'));
  assert.ok(scenarioList < shell.indexOf('id="scenario-observations"'));
  assert.equal(client().get('scenario-filter-panel').open, false);
  assert.equal(client({ search: '?surface=web' }).get('scenario-filter-panel').open, true);
  assert.equal(client({ search: '?targets=missing' }).get('scenario-filter-panel').open, true);
  assert.equal(client({ search: '?surface=unknown' }).get('scenario-filter-panel').open, false);
});
