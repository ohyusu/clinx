import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import {
  workspaceDefinitionHtml,
  workspaceDefinitionPolicy,
} from '../dist/review-workspace-definition-ui.js';

const definition = {
  version: 1,
  name: 'sample',
  sources: [{ id: 'web', inputs: ['src', 'package.json'], exclude: ['src/generated'] }],
  context: [{ source: 'web', path: 'README.md', description: 'Project guide', when: ['always'] }],
  checks: [
    {
      id: 'web-test',
      source: 'web',
      description: 'Run project tests',
      command: ['npm', 'test'],
      cwd: '.',
      timeoutMs: 120000,
      sideEffects: 'local',
      result: { format: 'exit-code' },
    },
  ],
};
const initial = { state: 'absent', allowApply: true, configDigest: null };
const prepared = {
  mode: 'create',
  digest: 'preview-digest',
  definition,
  sources: [{ id: 'web', root: '/sample/web', files: 3, digest: 'input-digest' }],
  changes: {
    name: true,
    context: true,
    sources: { added: ['web'], removed: [], changed: [], rebound: [] },
    checks: { added: ['web-test'], removed: [], changed: [] },
  },
  context: [
    { source: 'web', path: 'README.md', resolved: '/sample/web/README.md', state: 'included' },
  ],
  checks: [{ ...definition.checks[0], cwd: '/sample/web', readiness: 'not-checked' }],
  taskScope: { inspected: 0, explicit: 0, implicit: [], preserved: true },
  executed: false,
  readiness: 'not-checked',
};

function client(locale = 'en') {
  const elements = new Map();
  const requests = [];
  const resets = [];
  const downloads = [];
  const html = workspaceDefinitionHtml(locale);
  class Element {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this.dataset = {};
      this.attributes = new Map();
      this.parentElement = null;
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.hidden = false;
      this.files = [];
      this._text = '';
      this.classList = { toggle() {} };
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent ?? '').join('');
    }
    set textContent(value) {
      this.replaceChildren();
      this._text = String(value);
    }
    set innerHTML(_value) {
      throw new Error('Definitions and native paths must be rendered as literal text');
    }
    append(...children) {
      for (const child of children) {
        child.parentElement = this;
        this.children.push(child);
      }
    }
    replaceChildren(...children) {
      this.children = [];
      this._text = '';
      this.append(...children);
    }
    remove() {
      if (this.parentElement)
        this.parentElement.children = this.parentElement.children.filter((child) => child !== this);
    }
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.tagName.toLowerCase() === selector ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
    focus() {}
    click() {
      downloads.push({ href: this.href, download: this.download });
    }
  }
  for (const [, tag, id] of html.matchAll(/<([a-z]+)[^>]*\bid="([^"]+)"/g)) {
    const element = new Element(tag);
    element.id = id;
    elements.set(id, element);
  }
  const get = (id) => {
    assert.ok(elements.has(id), 'Unknown page element: ' + id);
    return elements.get(id);
  };
  const context = vm.createContext({
    window: {
      clinxDraft: { reset: (id) => resets.push(id), confirmReplaceAsync: async () => true },
    },
    document: {
      documentElement: { lang: locale },
      getElementById: get,
      createElement: (tag) => new Element(tag),
      createTextNode: (text) => Object.assign(new Element('#text'), { textContent: text }),
      body: new Element('body'),
    },
    URLSearchParams,
    TextEncoder,
    Blob,
    URL: { createObjectURL: () => 'blob:definition', revokeObjectURL() {} },
    location: { pathname: '/workspace-definition', hash: '#token=fixture' },
    history: { replaceState() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout,
    clearTimeout,
    fetch: (path, options = {}) =>
      new Promise((resolve, reject) => {
        requests.push({
          path,
          method: options.method ?? 'GET',
          body: options.body ? JSON.parse(options.body) : undefined,
          reject,
          respond(data, status = 200) {
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText: String(status),
              json: async () => data,
            });
          },
        });
      }),
  });
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1], context);
  return { get, requests, resets, downloads, run: (source) => vm.runInContext(source, context) };
}
const tick = () => new Promise(setImmediate);
async function boot(c, data = initial) {
  assert.equal(c.requests[0].path, '/api/workspace-definition');
  c.requests[0].respond(data);
  await tick();
}
function read(c, value = definition) {
  c.get('definition-json').value = JSON.stringify(value);
  c.get('load-definition').onclick();
}
function bind(c, directory = '/sample/web') {
  const input = c.get('bindings').querySelectorAll('input')[0];
  input.value = directory;
  input.oninput();
  c.get('reason').value = 'Connect this machine';
  return input;
}
async function preview(c, data = prepared) {
  const promise = c.get('preview-button').onclick();
  const request = c.requests.at(-1);
  assert.equal(request.path, '/api/workspace-definition/preview');
  request.respond(data);
  await promise;
}

test('definition import previews exact bindings and saves only after explicit review', async () => {
  const c = client();
  await boot(c);
  read(c, { definition, definitionDigest: 'export-digest', configDigest: 'other-machine' });
  bind(c);
  assert.equal(c.requests.length, 1, 'reading a definition does not write or execute');
  const pending = c.get('preview-button').onclick();
  assert.deepEqual(c.requests.at(-1).body, {
    definition,
    bindings: [{ source: 'web', path: '/sample/web' }],
    expectedConfigDigest: null,
    reason: 'Connect this machine',
  });
  c.requests.at(-1).respond(prepared);
  await pending;
  assert.equal(c.get('save').disabled, true);
  assert.match(c.get('preview-result').textContent, /have not been tested/);
  c.get('confirm').checked = true;
  c.get('confirm').onchange();
  assert.equal(c.get('save').disabled, false);
  const saving = c.get('save').onclick();
  assert.equal(c.requests.at(-1).path, '/api/workspace-definition');
  assert.equal(c.requests.at(-1).body.expectedPreviewDigest, 'preview-digest');
  c.requests.at(-1).respond({ path: 'clinx.config.json', created: true, unchanged: false });
  await saving;
  assert.equal(c.get('saved').hidden, false);
  assert.equal(c.get('save').disabled, true);
  assert.deepEqual(c.resets, ['definition-form']);
});

test('edits invalidate a pending preview and reject stale save actions', async () => {
  const c = client();
  await boot(c);
  read(c);
  const input = bind(c);
  const pending = c.get('preview-button').onclick();
  input.value = '/sample/other';
  input.oninput();
  c.requests.at(-1).respond(prepared);
  await pending;
  assert.equal(c.get('save').disabled, true);
  assert.equal(c.get('preview-result').textContent, '');
  await c.get('save').onclick();
  assert.equal(c.requests.length, 2);
});

test('uncertain saves preserve the draft and require configuration refresh before another preview', async () => {
  const c = client();
  await boot(c, { ...initial, state: 'valid', configDigest: 'current-config', definition });
  read(c);
  bind(c);
  await preview(c, { ...prepared, mode: 'replace' });
  c.get('confirm').checked = true;
  const saving = c.get('save').onclick();
  c.requests.at(-1).reject(new Error('Connection lost'));
  await saving;
  assert.match(c.get('message').textContent, /not confirmed/);
  assert.equal(c.get('save').disabled, true);
  assert.equal(c.get('preview-button').disabled, true);
  assert.equal(c.get('reason').value, 'Connect this machine');
  assert.deepEqual(c.resets, []);
  assert.equal(c.requests.length, 3);
  const reloading = c.get('reload').onclick();
  c.requests
    .at(-1)
    .respond({ ...initial, state: 'valid', configDigest: 'observed-config', definition });
  await reloading;
  assert.equal(c.get('preview-button').disabled, false);
  const preparing = c.get('preview-button').onclick();
  assert.equal(c.requests.at(-1).body.expectedConfigDigest, 'observed-config');
  c.requests.at(-1).respond({ ...prepared, mode: 'unchanged' });
  await preparing;
});

test('read-only access permits inspecting a definition without granting import', async () => {
  const c = client();
  await boot(c, {
    ...initial,
    state: 'valid',
    allowApply: false,
    configDigest: 'current',
    definition,
  });
  read(c);
  assert.equal(c.get('binding-fields').disabled, true);
  assert.equal(c.get('preview-button').disabled, true);
  await c.get('preview-button').onclick();
  assert.equal(c.requests.length, 1);
  c.get('download').onclick();
  assert.deepEqual(c.downloads, [
    { href: 'blob:definition', download: 'clinx-workspace-definition.json' },
  ]);
});

test('definition changes retain paths only for unchanged project and source semantics', async () => {
  const c = client();
  await boot(c);
  read(c);
  bind(c);
  read(c, { ...definition, checks: [] });
  assert.equal(c.get('bindings').querySelectorAll('input')[0].value, '/sample/web');
  read(c, { ...definition, name: 'different-project' });
  assert.equal(c.get('bindings').querySelectorAll('input')[0].value, '');
});

test('malformed, duplicate and local-path-bearing definitions do not enable preview', async () => {
  const c = client();
  await boot(c);
  for (const value of [
    { ...definition, sources: [...definition.sources, ...definition.sources] },
    { ...definition, sources: [{ ...definition.sources[0], path: '/other-machine' }] },
    { ...definition, sources: [{ ...definition.sources[0], id: '<img src=x>' }] },
  ]) {
    read(c, value);
    assert.equal(c.get('preview-button').disabled, true);
    assert.equal(c.requests.length, 1);
  }
  c.get('definition-json').value = '{broken';
  c.get('load-definition').onclick();
  assert.match(c.get('message').textContent, /not valid JSON/);
});

test('failed file reads do not reinterpret the previous draft as a successful import', async () => {
  const c = client();
  await boot(c);
  c.get('definition-json').value = JSON.stringify(definition);
  c.get('definition-file').files = [
    {
      size: 10,
      text: async () => {
        throw Error('File unavailable');
      },
    },
  ];
  await c.get('definition-file').onchange();
  assert.equal(c.get('message').textContent, 'File unavailable');
  assert.equal(c.get('preview-button').disabled, true);
  assert.equal(c.requests.length, 1);
});

test('planned configuration bytes distinguish creation, proposed replacement and an unchanged file', async () => {
  for (const [mode, expected] of [
    ['create', /planned for creation and has not been written/],
    ['replace', /replacement bytes that have not been applied; the current file is retained/],
    ['unchanged', /matches the current configuration; no write is needed/],
  ]) {
    const c = client();
    await boot(c);
    read(c);
    bind(c);
    await preview(c, {
      ...prepared,
      mode,
      plannedConfiguration: {
        path: 'clinx.config.json',
        digest: 'planned-digest',
        bytes: 400,
        mode: 384,
        current: mode === 'create' ? 'absent' : 'present',
        observation: 'planned',
        selectedBySources: ['web'],
      },
    });
    const text = c.get('preview-result').textContent;
    assert.match(text, /including planned configuration bytes/);
    assert.match(text, expected);
    if (mode !== 'create') assert.doesNotMatch(text, /has not been written/);
    assert.match(text, /have not been tested/);
  }
});

test('preview values and commands are literal text and both locales carry the exact script policy', async () => {
  const c = client();
  await boot(c);
  read(c, { ...definition, name: '<script>not executed</script>' });
  bind(c);
  await preview(c, {
    ...prepared,
    sources: [{ ...prepared.sources[0], root: '<img src=x onerror=bad()>' }],
    checks: [{ ...prepared.checks[0], command: ['echo', '<script>bad()</script>'] }],
  });
  assert.match(c.get('definition-summary').textContent, /<script>not executed<\/script>/);
  assert.match(c.get('preview-result').textContent, /<img src=x onerror=bad\(\)>/);
  for (const locale of ['en', 'zh-CN']) {
    const html = workspaceDefinitionHtml(locale);
    const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
    assert.ok(
      workspaceDefinitionPolicy.includes(
        "'sha256-" + createHash('sha256').update(script).digest('base64') + "'",
      ),
    );
    assert.match(html, /data-track-draft/);
    assert.doesNotMatch(
      html,
      /<input[^>]+id="(?:digest|expectedConfigDigest|expectedPreviewDigest)"/,
    );
  }
});
