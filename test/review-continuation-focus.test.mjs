import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { continuationHtml } from '../dist/review-continuation-ui.js';

const operation = '12345678-1234-4234-8234-123456789abc';

function continuationPage(hash, locale = 'en', gateway = {}) {
  const nodes = new Map(),
    requests = [],
    copied = [],
    historyUrls = [],
    storage = new Map([
      ['clinx-review-token', 'fixture-token'],
      ...(gateway.saved ?? []),
      ...(gateway.remembered
        ? [['clinx-browser-host-selection:/tasks/change', JSON.stringify(gateway.remembered)]]
        : []),
    ]),
    focusSection = { open: false };
  function node() {
    const attributes = new Map(),
      classes = new Set();
    return {
      value: '',
      textContent: '',
      dataset: {},
      children: [],
      hidden: false,
      disabled: false,
      classList: {
        toggle(name, enabled) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
        contains: (name) => classes.has(name),
      },
      setAttribute(name, value) {
        attributes.set(name, value);
      },
      getAttribute: (name) => attributes.get(name) ?? null,
      removeAttribute(name) {
        attributes.delete(name);
        if (name === 'href') delete this.href;
      },
      get options() {
        return this.children;
      },
      replaceChildren(...children) {
        this.children = children;
      },
      append(...children) {
        this.children.push(...children);
      },
      closest() {
        return focusSection;
      },
      focus() {
        this.focused = true;
      },
      select() {
        this.selected = true;
      },
    };
  }
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  }
  const originalTask = {
    title: 'Existing request',
    outcome: 'Inspect the implementation',
    mode: 'design',
    scope: ['Current project'],
    invariants: [],
    authority: ['Design only'],
    nonGoals: [],
    context: [],
  };
  const context = createContext({
    document: {
      getElementById: get,
      documentElement: { lang: locale },
      createElement: node,
      createTextNode: (text) => ({ textContent: text }),
    },
    URLSearchParams,
    crypto: { randomUUID: () => operation },
    location: { pathname: gateway.pathname ?? '/tasks/change/continuation', hash },
    history: {
      replaceState(_state, _title, url) {
        historyUrls.push(url);
      },
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    navigator: {
      clipboard: {
        writeText: async (text) => {
          if (gateway.clipboardError) throw new Error(gateway.clipboardError);
          copied.push(text);
        },
      },
    },
    fetch: async (path, options = {}) => {
      requests.push({ path, options });
      await gateway.beforeRequest?.(path);
      if (path.endsWith('/api/host-work'))
        return gateway.historyRead
          ? gateway.historyRead()
          : {
              ok: true,
              json: async () => gateway.history ?? { records: [], issues: [], truncated: false },
            };
      if (path.endsWith('/api/host-turns'))
        return gateway.read
          ? gateway.read()
          : {
              ok: true,
              json: async () => ({
                enabled: gateway.enabled ?? false,
                task: { id: 'change', title: originalTask.title },
                allowCreate: gateway.allowCreate ?? false,
                endpoint: gateway.endpoint ?? '/fixture/native.sock',
                scopes: gateway.scopes ?? [{ source: 'web', directory: '/fixture/web' }],
              }),
            };
      if (path.includes('/api/continuation?') && gateway.contextError)
        throw new Error(gateway.contextError);
      const query = new URLSearchParams(path.split('?')[1]);
      if (path.includes('/api/continuation?') && query.has('digest') && gateway.changedBinding)
        return { ok: false, json: async () => ({ error: 'The inspected binding changed' }) };
      const focus = query.get('focus') || gateway.recordedFocus || 'discover';
      if (path.includes('/api/host-continuation?')) {
        const input = {
          id: query.get('id'),
          host: query.get('host'),
          session: query.get('session'),
          focus,
          ...(query.has('feedback') ? { feedback: query.get('feedback') } : {}),
          ...(query.has('feedbackSelection')
            ? { feedbackSelection: JSON.parse(query.get('feedbackSelection')) }
            : {}),
          ...(query.has('source') ? { source: query.get('source') } : {}),
          ...(query.has('purpose') ? { purpose: query.get('purpose') } : {}),
          ...(query.has('investigationPrevious') && !gateway.omitTerminalPrevious
            ? {
                investigationPrevious: Object.hasOwn(gateway, 'terminalPrevious')
                  ? gateway.terminalPrevious
                  : JSON.parse(query.get('investigationPrevious')),
              }
            : {}),
          ...((query.has('requirementInvestigation') && !gateway.omitTerminalRequirement) ||
          Object.hasOwn(gateway, 'terminalRequirement')
            ? {
                requirementInvestigation: Object.hasOwn(gateway, 'terminalRequirement')
                  ? gateway.terminalRequirement
                  : JSON.parse(query.get('requirementInvestigation')),
              }
            : {}),
          ...(query.has('investigation') && !gateway.omitTerminalInvestigation
            ? {
                investigation:
                  gateway.terminalInvestigation ??
                  gateway.investigation ??
                  JSON.parse(query.get('investigation')),
              }
            : {}),
        };
        return {
          ok: true,
          json: async () => ({
            input,
            shell: 'original-fixture-command',
            argv: ['original-fixture-command'],
          }),
        };
      }
      const data = path.includes('/api/host-sessions')
        ? { scopes: [], allowHostRead: false, digest: 'scope-digest' }
        : path.includes('/api/host-operations/')
          ? {
              state: 'not-started',
              request: { input: { id: operation }, createdAt: '2026-01-01T00:00:00Z' },
            }
          : {
              digest: 'd'.repeat(64),
              ...(query.has('feedback')
                ? {
                    selectedFeedback: {
                      id: query.get('feedback'),
                      sequence: 1,
                      latestEventSha256: 'a'.repeat(64),
                    },
                  }
                : {}),
              ...(query.has('purpose') && !gateway.omitPurpose
                ? { purpose: query.get('purpose'), focus }
                : {}),
              ...((query.has('investigationPrevious') && !gateway.omitPrevious) ||
              Object.hasOwn(gateway, 'investigationPrevious')
                ? {
                    investigationPrevious: Object.hasOwn(gateway, 'investigationPrevious')
                      ? gateway.investigationPrevious
                      : JSON.parse(query.get('investigationPrevious')),
                  }
                : {}),
              ...((query.has('requirementInvestigation') && !gateway.omitRequirement) ||
              Object.hasOwn(gateway, 'requirementInvestigation')
                ? {
                    requirementInvestigation: Object.hasOwn(gateway, 'requirementInvestigation')
                      ? gateway.requirementInvestigation
                      : JSON.parse(query.get('requirementInvestigation')),
                  }
                : {}),
              ...(query.has('investigation') && !gateway.omitInvestigation
                ? { investigation: gateway.investigation ?? JSON.parse(query.get('investigation')) }
                : {}),
              ...(gateway.workItem ? { selectedWorkItem: gateway.workItem.selection } : {}),
              markdown: `Prepared context for ${focus}`,
              ...(gateway.brief
                ? {
                    summary: {
                      focus,
                      outcome: originalTask.outcome,
                      next: gateway.checkpoint?.note.next ?? null,
                      inputsChanged: !!gateway.changes?.length,
                    },
                  }
                : {}),
              snapshot: gateway.locatorOnly
                ? null
                : {
                    task: originalTask,
                    ...(gateway.workItem ? { selectedWorkItem: gateway.workItem } : {}),
                    checkpoint: gateway.checkpoint || null,
                    focus,
                    sources: [],
                    references: [],
                    changes: gateway.changes || [],
                    evidence: { records: [] },
                    feedback: { records: [] },
                  },
            };
      return { ok: true, json: async () => data };
    },
  });
  runInContext(continuationHtml(locale).match(/<script>([\s\S]*)<\/script>/)[1], context);
  return { get, requests, copied, focusSection, originalTask, storage, historyUrls };
}

const settled = () => new Promise((resolve) => setImmediate(resolve));
const continuationRequests = (page) =>
  page.requests.filter(({ path }) => path.includes('/api/continuation?'));

test('proposal purpose stays fixed through context copy, native gateway and return to task', async () => {
  const page = continuationPage('#purpose=work-items', 'en', { enabled: true });
  await settled();
  assert.equal(page.get('focus').value, 'contract');
  assert.equal(page.get('focus').disabled, true);
  assert.equal(page.get('scenario').disabled, true);
  assert.equal(page.get('copy').textContent, 'Copy proposal request');
  assert.match(page.get('work-intent-stage').textContent, /propose a division/);
  for (const id of ['browser-host', 'connection-settings'])
    assert.match(page.get(id).href, /purpose=work-items/);
  await page.get('copy').onclick();
  const query = new URLSearchParams(continuationRequests(page).at(-1).path.split('?')[1]);
  assert.equal(query.get('purpose'), 'work-items');
  assert.equal(query.get('focus'), 'contract');
  assert.equal(query.get('digest'), 'd'.repeat(64));
  assert.equal(page.get('copy-results').href, '/tasks/change/#work-item-proposal');
  assert.match(page.get('copy-results').textContent, /work-item suggestion/);
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('proposal purpose rejects mixed scopes and never falls back to generic work', async () => {
  for (const extra of [
    'scenario=x',
    'feedback=x',
    'workItem=x&workItemDigest=' + '8'.repeat(64),
    'verification=x',
    'focus=build',
    'purpose=work-items',
  ]) {
    const page = continuationPage('#purpose=work-items&' + extra);
    await settled();
    assert.equal(page.requests.length, 0);
    assert.equal(page.get('copy').disabled, true);
    assert.match(page.get('message').textContent, /proposal link is invalid/);
  }
  const missing = continuationPage('#purpose=work-items', 'en', { omitPurpose: true });
  await settled();
  assert.equal(missing.get('copy').disabled, true);
  assert.match(missing.get('message').textContent, /does not preserve the proposal purpose/);
});

const questionSelection = { id: operation, digest: '8'.repeat(64) };
const questionHash = (extra = {}) =>
  '#' +
  new URLSearchParams({
    purpose: 'investigate',
    focus: 'discover',
    investigation: JSON.stringify(questionSelection),
    ...extra,
  });

test('investigation context copy and native navigation retain the selected questions while honestly keeping external replies outside local reports', async () => {
  const page = continuationPage(questionHash(), 'en', { enabled: true });
  await settled();
  assert.equal(page.get('focus').value, 'discover');
  assert.equal(page.get('focus').disabled, true);
  assert.equal(page.get('copy').textContent, 'Copy investigation request');
  assert.match(page.get('work-intent-stage').textContent, /investigate available facts first/);
  for (const id of ['browser-host', 'connection-settings']) {
    const query = new URLSearchParams(page.get(id).href.split('#')[1]);
    assert.equal(query.get('purpose'), 'investigate');
    assert.deepEqual(JSON.parse(query.get('investigation')), questionSelection);
  }
  await page.get('copy').onclick();
  const query = new URLSearchParams(continuationRequests(page).at(-1).path.split('?')[1]);
  assert.equal(query.get('purpose'), 'investigate');
  assert.equal(query.get('focus'), 'discover');
  assert.deepEqual(JSON.parse(query.get('investigation')), questionSelection);
  assert.equal(query.get('digest'), 'd'.repeat(64));
  assert.equal(page.get('copy-results').href, '/tasks/change/');
  assert.match(
    page.get('copy-next').children.at(-1).textContent,
    /Review the reply in that AI tool/,
  );
  assert.match(page.get('copy-next').children.at(-1).textContent, /complete retained archive/);
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('investigation terminal preparation retains exact selection, scopes recovery to it, and rejects a replaced returned selection', async () => {
  const page = continuationPage(questionHash());
  await settled();
  page.get('host').value = 'codex';
  page.get('session').value = '11111111-1111-4111-8111-111111111111';
  await page.get('host-prepare').onclick();
  const prepared = page.requests.find(({ path }) => path.includes('/api/host-continuation?')),
    query = new URLSearchParams(prepared.path.split('?')[1]);
  assert.equal(query.get('purpose'), 'investigate');
  assert.equal(query.get('focus'), 'discover');
  assert.deepEqual(JSON.parse(query.get('investigation')), questionSelection);
  const saved = [...page.storage.entries()].find(([key]) =>
    key.startsWith('clinx-host-continuation:'),
  );
  assert.ok(
    saved[0].includes(':investigation:' + questionSelection.id + ':' + questionSelection.digest),
  );
  assert.deepEqual(JSON.parse(saved[1]).investigation, questionSelection);
  assert.match(page.get('host-message').textContent, /Prepared only/);

  for (const terminalGateway of [
    { omitTerminalInvestigation: true },
    { terminalInvestigation: { ...questionSelection, digest: '9'.repeat(64) } },
  ]) {
    const rejected = continuationPage(questionHash(), 'en', terminalGateway);
    await settled();
    rejected.get('host').value = 'codex';
    rejected.get('session').value = '11111111-1111-4111-8111-111111111111';
    await rejected.get('host-prepare').onclick();
    assert.equal(rejected.get('host-copy').disabled, true);
    assert.equal(rejected.get('host-command').value, '');
    assert.match(rejected.get('host-message').textContent, /does not preserve the investigation/);
    assert.ok(
      ![...rejected.storage.keys()].some((key) => key.startsWith('clinx-host-continuation:')),
    );
  }

  const wrong = continuationPage(questionHash(), 'en', { omitInvestigation: true });
  await settled();
  assert.equal(wrong.get('copy').disabled, true);
  assert.match(wrong.get('message').textContent, /does not preserve the investigation/);
  const mixed = continuationPage(questionHash(), 'en', {
    investigation: { ...questionSelection, digest: '9'.repeat(64) },
  });
  await settled();
  assert.equal(mixed.get('copy').disabled, true);
  assert.equal(mixed.get('browser-host').getAttribute('aria-disabled'), 'true');
});

test('invalid investigation links and mixed scopes cannot prepare generic context or start host work', async () => {
  for (const hash of [
    '#purpose=investigate',
    ...['null', 'false', '0', '""', '{}', '[]', '{broken'].map((investigationPrevious) =>
      questionHash({ investigationPrevious }),
    ),
    questionHash({ focus: 'contract' }),
    questionHash({ scenario: 'checkout' }),
    questionHash({ feedback: 'existing' }),
    questionHash({ verification: 'existing' }),
    questionHash({ investigation: JSON.stringify({ ...questionSelection, digest: 'invalid' }) }),
    questionHash() + '&investigation=' + encodeURIComponent(JSON.stringify(questionSelection)),
    '#' + new URLSearchParams({ investigation: JSON.stringify(questionSelection) }),
  ]) {
    const page = continuationPage(hash);
    await settled();
    assert.equal(page.requests.length, 0, hash);
    assert.equal(page.get('copy').disabled, true);
    assert.match(page.get('message').textContent, /investigation link is invalid/);
  }
});

test('all supported focus links prepare and copy the chosen context without changing mode or authority', async () => {
  for (const focus of ['discover', 'contract', 'build', 'verify', 'learn']) {
    const page = continuationPage('#focus=' + focus);
    await settled();
    assert.equal(page.get('focus').value, focus);
    assert.equal(continuationRequests(page).length, 1);
    assert.equal(
      new URLSearchParams(continuationRequests(page)[0].path.split('?')[1]).get('focus'),
      focus,
    );
    assert.equal(page.get('copy').disabled, false);
    assert.equal(page.originalTask.mode, 'design');
    assert.deepEqual(page.originalTask.authority, ['Design only']);
    await page.get('copy').onclick();
    assert.deepEqual(page.copied, [`Prepared context for ${focus}`]);
    const copyQuery = new URLSearchParams(continuationRequests(page)[1].path.split('?')[1]);
    assert.equal(copyQuery.get('focus'), focus);
    assert.equal(copyQuery.get('digest'), 'd'.repeat(64));
    assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
    assert.match(page.get('message').textContent, /Paste into your existing AI session/);
  }
});

test('focus combines with existing scenario, feedback and operation deep links', async () => {
  const page = continuationPage(
    `#focus=build&scenario=consumer-path&feedback=original-problem&operation=${operation}`,
  );
  await settled();
  assert.equal(page.get('scenario').value, 'consumer-path');
  assert.equal(page.get('feedback').value, 'original-problem');
  const query = new URLSearchParams(continuationRequests(page)[0].path.split('?')[1]);
  assert.equal(query.get('focus'), 'build');
  assert.equal(query.get('scenario'), 'consumer-path');
  assert.equal(query.get('feedback'), 'original-problem');
  assert.ok(
    page.requests.some(({ path }) => path === `/tasks/change/api/host-operations/${operation}`),
  );
  await page.get('copy').onclick();
  assert.equal(
    page.get('copy-results').href,
    '/tasks/change/results#scenario=consumer-path&work=' + operation,
  );
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('invalid, blank and repeated focus links never fall back or prepare context on reload', async () => {
  for (const selection of [
    'focus=',
    'focus=deploy',
    'focus=%20build',
    'focus=BUILD',
    'focus=build&focus=build',
    'focus=discover&focus=verify',
  ]) {
    const page = continuationPage(`#${selection}&operation=${operation}`);
    await settled();
    assert.match(page.get('message').textContent, /invalid or repeated focus/);
    assert.equal(page.get('copy').disabled, true);
    assert.equal(page.get('browser-host').href, undefined);
    let prevented = false;
    page.get('browser-host').onclick({
      preventDefault() {
        prevented = true;
      },
    });
    assert.equal(prevented, true);
    assert.equal(page.storage.has('clinx-browser-host-selection:/tasks/change'), false);
    assert.equal(page.focusSection.open, true);
    assert.equal(page.requests.length, 0);
    await page.get('reload').onclick();
    await page.get('retry-context').onclick();
    assert.equal(page.requests.length, 0);
    assert.equal(page.get('copy').disabled, true);
  }
});

test('explicitly choosing a valid stage recovers an invalid link while retaining linked context', async () => {
  const page = continuationPage(
    '#focus=wrong&scenario=consumer-path&feedback=original-problem',
    'zh-CN',
  );
  await settled();
  assert.match(page.get('message').textContent, /工作阶段无效或重复/);
  page.get('focus').value = 'verify';
  await page.get('focus').onchange();
  const query = new URLSearchParams(continuationRequests(page)[0].path.split('?')[1]);
  assert.equal(query.get('focus'), 'verify');
  assert.equal(query.get('scenario'), 'consumer-path');
  assert.equal(query.get('feedback'), 'original-problem');
  assert.equal(page.get('copy').disabled, false);
  assert.match(page.get('message').textContent, /当前上下文已准备好/);
});

test('a link without focus preserves the recorded-focus request instead of forcing a stage', async () => {
  const page = continuationPage('#scenario=consumer-path');
  await settled();
  const query = new URLSearchParams(continuationRequests(page)[0].path.split('?')[1]);
  assert.equal(query.has('focus'), false);
  assert.equal(query.get('scenario'), 'consumer-path');
});

test('the configured browser entry carries valid focus and linked context without starting native work', async () => {
  for (const focus of ['discover', 'contract', 'build', 'verify', 'learn']) {
    const page = continuationPage(
      `#focus=${focus}&scenario=consumer-path&feedback=original-problem`,
      'en',
      { enabled: true },
    );
    await settled();
    const entry = page.get('browser-host');
    assert.equal(entry.hidden, false);
    assert.equal(entry.getAttribute('aria-disabled'), 'false');
    assert.equal(page.get('copy').disabled, false);
    assert.equal(page.get('copy').classList.contains('primary-button'), false);
    assert.equal(page.get('native-gateway').classList.contains('is-enabled'), true);
    assert.equal(page.get('native-gateway').dataset.state, 'enabled');
    assert.equal(page.get('native-gateway').hidden, false);
    assert.equal(page.get('native-work-steps').hidden, false);
    assert.equal(page.get('copy-work-steps').hidden, true);
    assert.equal(page.get('native-heading').hidden, false);
    assert.equal(page.get('copy-gateway').classList.contains('is-primary'), false);
    assert.match(page.get('native-status').textContent, /No session was connected or work started/);
    page.get('host').value = 'codex';
    page.get('host-source').value = 'web';
    page.get('session').value = operation;
    entry.onclick();
    assert.ok(entry.href.startsWith('/tasks/change/agent#'));
    const selectors = new URLSearchParams(entry.href.split('#')[1]);
    assert.equal(selectors.get('focus'), focus);
    assert.equal(selectors.get('scenario'), 'consumer-path');
    assert.equal(selectors.get('feedback'), 'original-problem');
    assert.equal(page.storage.has('clinx-browser-host-selection:/tasks/change'), false);
    assert.equal(page.requests.filter(({ path }) => path.endsWith('/api/host-turns')).length, 1);
    assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
    assert.ok(page.requests.every(({ path }) => !path.includes('/api/host-turns/')));
  }
});

test('disabled browser continuation keeps copy prominent and usable', async () => {
  const page = continuationPage('#focus=contract', 'zh-CN');
  await settled();
  assert.equal(page.get('browser-host').hidden, true);
  assert.equal(page.get('browser-host').href, undefined);
  assert.equal(page.get('copy').classList.contains('primary-button'), true);
  assert.match(page.get('native-status').textContent, /在你常用的 AI 工具中继续/);
  assert.equal(page.get('native-work-steps').hidden, true);
  assert.equal(page.get('copy-work-steps').hidden, false);
  assert.equal(page.get('native-gateway').classList.contains('is-enabled'), false);
  assert.equal(page.get('native-gateway').dataset.state, 'disabled');
  assert.equal(page.get('native-gateway').hidden, true);
  assert.equal(page.get('native-heading').hidden, true);
  assert.equal(page.get('copy-gateway').classList.contains('is-primary'), true);
  assert.equal(page.get('copy-heading').textContent, '在已有 AI 会话中继续');
  await page.get('copy').onclick();
  assert.deepEqual(page.copied, ['Prepared context for contract']);
  assert.equal(page.get('copy-next').hidden, false);
  assert.equal(page.get('copy-results').hidden, false);
  assert.equal(page.get('copy-results').href, '/tasks/change/results');
  page.get('focus').value = 'verify';
  await page.get('focus').onchange();
  assert.equal(page.get('copy-next').hidden, true);
  assert.equal(page.get('copy-results').hidden, true);
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('capability read errors and malformed responses do not destroy prepared context', async () => {
  for (const read of [
    async () => {
      throw new Error('Metadata transport unavailable');
    },
    async () => ({ ok: false, json: async () => ({ error: 'Configuration unavailable' }) }),
    async () => ({ ok: true, json: async () => ({ enabled: 'true' }) }),
  ]) {
    const page = continuationPage('#focus=build', 'en', { read });
    await settled();
    assert.match(page.get('native-status').textContent, /settings could not be read/);
    assert.equal(page.get('native-reload').hidden, false);
    assert.equal(page.get('native-gateway').dataset.state, 'error');
    assert.equal(page.get('native-gateway').hidden, false);
    assert.equal(page.get('native-gateway').classList.contains('is-enabled'), false);
    assert.equal(page.get('native-heading').hidden, true);
    assert.equal(page.get('native-issue-details').hidden, false);
    assert.ok(page.get('native-issue').textContent);
    assert.doesNotMatch(page.get('native-status').textContent, /not enabled/);
    assert.equal(page.get('browser-host').href, undefined);
    assert.equal(page.get('copy').disabled, false);
    assert.equal(page.get('text').value, 'Prepared context for build');
    await page.get('copy').onclick();
    assert.deepEqual(page.copied, ['Prepared context for build']);
  }
});

test('an older capability response cannot re-enable navigation after a newer disabled response', async () => {
  let release,
    reads = 0;
  const page = continuationPage('#focus=build', 'en', {
    read: () =>
      ++reads === 1
        ? new Promise((resolve) => {
            release = resolve;
          })
        : Promise.resolve({ ok: true, json: async () => ({ enabled: false }) }),
  });
  await settled();
  assert.equal(page.get('copy').disabled, false);
  await page.get('native-reload').onclick();
  release({ ok: true, json: async () => ({ enabled: true }) });
  await settled();
  assert.match(page.get('native-status').textContent, /Continue in your existing AI tool/);
  assert.equal(page.get('browser-host').hidden, true);
  assert.equal(page.get('browser-host').href, undefined);
  assert.equal(page.get('copy').disabled, false);
});

test('enabled browser navigation waits for valid current context and invalidates with linked edits', async () => {
  const failed = continuationPage('#focus=build', 'en', {
    enabled: true,
    contextError: 'Current task unavailable',
  });
  await settled();
  assert.equal(failed.get('browser-host').getAttribute('aria-disabled'), 'true');
  assert.equal(failed.get('browser-host').href, undefined);
  assert.equal(failed.get('copy').disabled, true);
  const page = continuationPage('#scenario=consumer-path', 'en', { enabled: true });
  await settled();
  assert.equal(
    new URLSearchParams(page.get('browser-host').href.split('#')[1]).get('focus'),
    'discover',
  );
  page.get('feedback').value = 'new-problem';
  page.get('feedback').oninput();
  assert.equal(page.get('browser-host').href, undefined);
  assert.equal(page.get('browser-host').getAttribute('aria-disabled'), 'true');
  await page.get('feedback').onchange();
  const selectors = new URLSearchParams(page.get('browser-host').href.split('#')[1]);
  assert.equal(selectors.get('scenario'), 'consumer-path');
  assert.equal(selectors.get('feedback'), 'new-problem');
});

test('remembered native selection reduces repeat choice without bypassing review', async () => {
  const page = continuationPage('#focus=build', 'en', {
    enabled: true,
    remembered: {
      version: 1,
      host: 'codex',
      source: 'web',
      session: operation,
      endpoint: '/fixture/native.sock',
      directory: '/fixture/web',
      title: 'Previous session',
    },
  });
  await settled();
  assert.equal(page.get('browser-host').textContent, 'Use the last selected session');
  assert.match(page.get('native-last-used').textContent, /remembered for this task/);
  assert.equal(page.get('browser-host').getAttribute('aria-disabled'), 'false');
  assert.match(page.get('browser-host').href, /\/agent#focus=build/);
  const before = page.storage.get('clinx-browser-host-selection:/tasks/change');
  page.get('host').value = 'codex';
  page.get('host-source').value = '';
  page.get('session').value = '';
  page.get('browser-host').onclick();
  assert.equal(page.storage.get('clinx-browser-host-selection:/tasks/change'), before);
  assert.equal(page.copied.length, 0);
});

test('a different endpoint, moved source or legacy selection is not advertised as reusable', async () => {
  const remembered = {
    version: 1,
    host: 'codex',
    source: 'web',
    session: operation,
    endpoint: '/fixture/native.sock',
    directory: '/fixture/web',
    title: 'Prior',
  };
  for (const override of [
    { endpoint: '/fixture/other.sock' },
    { scopes: [{ source: 'web', directory: '/fixture/moved' }] },
    { scopes: [{ source: 'web', directory: null }] },
    { remembered: { host: 'codex', source: 'web', session: operation } },
  ]) {
    const page = continuationPage('#focus=build', 'en', { enabled: true, remembered, ...override });
    await settled();
    assert.equal(page.get('browser-host').textContent, 'Open the AI workbench');
    assert.equal(page.get('native-last-used').hidden, true);
    assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
  }
});

test('available continuation actions precede optional selectors and terminal details in both locales', () => {
  for (const locale of ['en', 'zh-CN']) {
    const html = continuationHtml(locale);
    assert.equal((html.match(/id="browser-host"/g) || []).length, 1);
    assert.ok(html.indexOf('id="browser-host"') < html.indexOf('id="copy"'));
    assert.ok(html.indexOf('id="copy"') < html.indexOf('id="focus"'));
    assert.ok(html.indexOf('id="copy"') < html.indexOf('id="host-prepare"'));
    assert.match(html, /<h2 id="native-heading" hidden>/);
    assert.match(html, /<details><summary>(How context is checked|上下文核对规则)<\/summary>/);
    assert.equal((html.match(/id="message"/g) || []).length, 1);
    assert.equal((html.match(/id="text"/g) || []).length, 1);
    assert.match(html, /id="browser-host"[^>]*aria-disabled="true"[^>]*hidden/);
  }
});

test('initial loading prioritizes context and capability within the two-request server limit', async () => {
  const waiting = new Map(),
    completed = [];
  let active = 0,
    peak = 0;
  const page = continuationPage('#focus=build', 'en', {
    enabled: true,
    beforeRequest: async (path) => {
      active++;
      peak = Math.max(peak, active);
      if (active > 2) {
        active--;
        throw new Error('503: Too many active review requests');
      }
      try {
        await new Promise((resolve) => waiting.set(path, resolve));
      } finally {
        active--;
        completed.push(path);
      }
    },
  });
  await settled();
  const capabilityPath = '/tasks/change/api/host-turns',
    contextPath = '/tasks/change/api/continuation?focus=build',
    terminalPath = '/tasks/change/api/host-sessions',
    historyPath = '/tasks/change/api/host-work';
  assert.deepEqual(
    page.requests.map(({ path }) => path).sort(),
    [capabilityPath, contextPath].sort(),
  );
  assert.equal(waiting.has(terminalPath), false);
  assert.equal(page.get('native-gateway').dataset.state, 'loading');
  assert.equal(page.get('native-work-steps').hidden, true);
  assert.equal(page.get('copy-work-steps').hidden, true);
  assert.equal(page.get('native-heading').hidden, true);
  assert.equal(page.get('native-gateway').classList.contains('is-enabled'), false);
  assert.match(page.get('native-status').textContent, /Checking available ways/);
  assert.doesNotMatch(page.get('native-status').textContent, /not enabled/);
  waiting.get(contextPath)();
  await settled();
  assert.equal(page.get('copy').disabled, false);
  assert.equal(page.get('text').value, 'Prepared context for build');
  assert.equal(waiting.has(terminalPath), false);
  waiting.get(capabilityPath)();
  await settled();
  assert.equal(page.get('browser-host').getAttribute('aria-disabled'), 'false');
  assert.equal(waiting.has(terminalPath), true);
  assert.equal(waiting.has(historyPath), true);
  assert.deepEqual(completed, [contextPath, capabilityPath]);
  waiting.get(terminalPath)();
  waiting.get(historyPath)();
  await settled();
  assert.equal(active, 0);
  assert.equal(peak, 2);
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('failed primary or terminal metadata reads do not prevent independent loading', async () => {
  const capabilityFailure = continuationPage('#focus=build', 'en', {
    read: async () => {
      throw new Error('Capability unavailable');
    },
  });
  const contextFailure = continuationPage('#focus=build', 'en', {
    enabled: true,
    contextError: 'Context unavailable',
  });
  const terminalFailure = continuationPage('#focus=build', 'en', {
    enabled: true,
    beforeRequest: async (path) => {
      if (path.endsWith('/api/host-sessions')) throw new Error('Terminal scopes unavailable');
    },
  });
  await settled();
  for (const page of [capabilityFailure, contextFailure, terminalFailure])
    assert.ok(page.requests.some(({ path }) => path.endsWith('/api/host-sessions')));
  assert.equal(capabilityFailure.get('copy').disabled, false);
  assert.match(capabilityFailure.get('native-status').textContent, /could not be read/);
  assert.equal(contextFailure.get('copy').disabled, true);
  assert.equal(contextFailure.get('native-gateway').dataset.state, 'enabled');
  assert.match(contextFailure.get('native-status').textContent, /Read the current task context/);
  assert.equal(terminalFailure.get('copy').disabled, false);
  assert.equal(terminalFailure.get('browser-host').getAttribute('aria-disabled'), 'false');
  assert.match(terminalFailure.get('session-message').textContent, /Terminal scopes unavailable/);
  await terminalFailure.get('copy').onclick();
  assert.deepEqual(terminalFailure.copied, ['Prepared context for build']);
});

test('the primary copy action rejects changed context and keeps stale text unavailable', async () => {
  for (const enabled of [false, true]) {
    const page = continuationPage('#focus=build', 'en', { enabled, changedBinding: true });
    await settled();
    await page.get('copy').onclick();
    assert.deepEqual(page.copied, []);
    assert.equal(page.get('copy').disabled, true);
    assert.equal(page.get('text').value, '');
    assert.equal(page.get('browser-host').href, undefined);
    assert.match(page.get('message').textContent, /binding changed.*Reload and review/);
    assert.equal(page.get('retry-context').hidden, false);
  }
});

test('clipboard failure reveals and selects the checked context for manual copying', async () => {
  const page = continuationPage('#focus=build', 'en', {
    clipboardError: 'No clipboard permission',
  });
  await settled();
  await page.get('copy').onclick();
  assert.deepEqual(page.copied, []);
  assert.equal(page.focusSection.open, true);
  assert.equal(page.get('text').focused, true);
  assert.equal(page.get('text').selected, true);
  assert.equal(page.get('text').value, 'Prepared context for build');
  assert.equal(page.get('copy-next').hidden, false);
  assert.equal(page.get('copy-results').hidden, false);
  assert.match(page.get('message').textContent, /selected for manual copying/);
  const query = new URLSearchParams(continuationRequests(page)[1].path.split('?')[1]);
  assert.equal(query.get('digest'), 'd'.repeat(64));
});

test('creation-enabled entry describes both starting and continuing without dispatching work', async () => {
  const page = continuationPage('#focus=build', 'zh-CN', { enabled: true, allowCreate: true });
  await settled();
  assert.match(page.get('native-status').textContent, /新建或选择已有会话/);
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('selected verification survives preparation, copying and the native link without starting work', async () => {
  const selection = {
    receipt: '.clinx/runs/33333333-3333-4333-8333-333333333333/receipt.json',
    claim: 'local',
    digest: 'a'.repeat(64),
  };
  const page = continuationPage(
    '#focus=build&verification=' + encodeURIComponent(JSON.stringify(selection)),
    'en',
    { enabled: true },
  );
  await settled();
  assert.equal(page.get('verification-context').hidden, false);
  await page.get('copy').onclick();
  for (const request of continuationRequests(page))
    assert.deepEqual(
      JSON.parse(new URLSearchParams(request.path.split('?')[1]).get('verification')),
      selection,
    );
  const link = new URL(page.get('browser-host').href, 'http://localhost');
  assert.deepEqual(
    JSON.parse(new URLSearchParams(link.hash.slice(1)).get('verification')),
    selection,
  );
  assert.equal(
    page.requests.some((r) => r.options.method === 'POST'),
    false,
  );
});
test('invalid or duplicate verification links do not silently prepare unrelated context', async () => {
  for (const query of [
    'verification=bad',
    'verification=null',
    'verification={}',
    'verification={}&verification={}',
  ]) {
    const page = continuationPage('#' + query);
    await settled();
    assert.equal(page.get('copy').disabled, true);
    assert.match(page.get('message').textContent, /result link is incomplete or invalid/);
    assert.equal(page.requests.length, 0);
  }
});

test('locator-only context keeps the task title when capability and context arrive in either order', async () => {
  for (const delayed of ['/api/host-turns', '/api/continuation?']) {
    let release;
    const page = continuationPage('#focus=build', 'en', {
      locatorOnly: true,
      beforeRequest: (path) =>
        path.includes(delayed)
          ? new Promise((resolve) => {
              release = resolve;
            })
          : undefined,
    });
    await settled();
    release();
    await settled();
    assert.equal(page.get('continue-task').textContent, 'Existing request');
    assert.equal(page.get('copy').disabled, false);
    assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
  }
});

test('copy entry removes its token while retaining the selected problem and stage for reload', async () => {
  const page = continuationPage(
    '#token=fixture-token&feedback=issue-a&scenario=sorting&focus=build',
  );
  await settled();
  assert.equal(
    page.historyUrls.at(-1),
    '/tasks/change/continuation#feedback=issue-a&scenario=sorting&focus=build&' +
      new URLSearchParams({
        feedbackSelection: JSON.stringify({ sequence: 1, digest: 'a'.repeat(64) }),
      }),
  );
  assert.ok(!page.historyUrls.at(-1).includes('token'));
});

const workRecord = (id, changes = {}) => ({
  id,
  kind: 'browser',
  host: 'codex',
  source: 'web',
  state: 'completed',
  connected: false,
  pendingRequests: 0,
  createdAt: '2026-01-01T10:00:00Z',
  instructionPreview: 'Inspect pagination and its empty state',
  ...changes,
});
function descendants(node) {
  return [
    node,
    ...node.children.flatMap((child) => (child.children ? descendants(child) : [child])),
  ];
}

test('AI entry exposes original work and results without replaying or replacing a linked new request', async () => {
  const unknown = '22345678-1234-4234-8234-123456789abc';
  const terminal = '32345678-1234-4234-8234-123456789abc';
  const page = continuationPage('#focus=verify&feedback=new-problem', 'en', {
    enabled: true,
    history: {
      records: [
        workRecord(operation, {
          instructionPreview: '<img onerror=bad> Compare both implementations',
        }),
        workRecord(unknown, { state: 'unknown' }),
        workRecord(terminal, {
          kind: 'terminal',
          host: 'claude',
          state: 'exited',
          instructionPreview: null,
        }),
      ],
      issues: [],
      truncated: false,
    },
  });
  await settled();
  assert.equal(page.get('work-history').hidden, false);
  const nodes = descendants(page.get('work-history-list'));
  assert.ok(nodes.some((n) => n.textContent === '<img onerror=bad> Compare both implementations'));
  const links = nodes.filter((n) => n.href).map((n) => n.href);
  assert.ok(links.includes('/tasks/change/agent#operation=' + operation));
  assert.ok(links.includes('/tasks/change/results#work=' + operation));
  assert.ok(links.includes('/tasks/change/agent#operation=' + unknown));
  assert.ok(!links.includes('/tasks/change/results#work=' + unknown));
  assert.ok(links.includes('/tasks/change/continuation#operation=' + terminal));
  assert.ok(nodes.some((n) => /No confirmed outcome/.test(n.textContent)));
  assert.equal(page.get('feedback').value, 'new-problem');
  assert.equal(page.get('work-history').open, false);
  assert.match(page.get('browser-host').href, /feedback=new-problem/);
  assert.ok(page.requests.every((r) => !r.options.method || r.options.method === 'GET'));
  assert.ok(!page.requests.some((r) => /host-turns\//.test(r.path)));
  assert.ok(!page.requests.some((r) => /host-operations\//.test(r.path)));
});

test('requirement work history uses its purpose and exact proposal destination in both locales', async () => {
  const ordinary = '22345678-1234-4234-8234-123456789abc',
    authored = '32345678-1234-4234-8234-123456789abc';
  for (const locale of ['en', 'zh-CN']) {
    const page = continuationPage('', locale, {
      history: {
        records: [
          workRecord(operation, { purpose: 'requirement', instructionPreview: null }),
          workRecord(ordinary, { instructionPreview: null }),
          workRecord(authored, {
            purpose: 'requirement',
            instructionPreview: '<original> Preserve the documented behavior',
          }),
        ],
        issues: [],
        truncated: false,
      },
    });
    await settled();
    const [requirement, generic, custom] = page.get('work-history-list').children;
    const requirementNodes = descendants(requirement),
      genericNodes = descendants(generic),
      customNodes = descendants(custom);
    assert.ok(
      requirementNodes.some(
        (node) =>
          node.textContent === (locale === 'en' ? 'Understand the requirement' : '理解需求'),
      ),
    );
    const destination = requirementNodes.find(
      (node) => node.href === '/tasks/change/agreement#proposalOperation=' + operation,
    );
    assert.ok(destination);
    assert.equal(
      destination.textContent,
      locale === 'en' ? 'Review requirement understanding' : '查看需求理解',
    );
    assert.ok(
      requirementNodes.some((node) => node.href === '/tasks/change/agent#operation=' + operation),
    );
    assert.ok(!requirementNodes.some((node) => node.href?.includes('/results#work=')));
    assert.ok(genericNodes.some((node) => node.href === '/tasks/change/results#work=' + ordinary));
    assert.ok(
      genericNodes.some(
        (node) => node.textContent === (locale === 'en' ? 'Advance the requirement' : '推进需求'),
      ),
    );
    assert.ok(
      customNodes.some(
        (node) => node.textContent === '<original> Preserve the documented behavior',
      ),
    );
    const originalRequest = customNodes.find((node) => node.className === 'work-history-request');
    assert.ok(originalRequest);
    assert.ok(!originalRequest.open);
    assert.ok(
      descendants(originalRequest).some(
        (node) =>
          node.textContent === (locale === 'en' ? 'Original request excerpt' : '原始请求摘要'),
      ),
    );
    assert.ok(!customNodes.some((node) => node.href && node.textContent.startsWith('<original>')));
    assert.ok(
      customNodes.some(
        (node) => node.href === '/tasks/change/agreement#proposalOperation=' + authored,
      ),
    );
    assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
    assert.ok(
      !page.requests.some(({ path }) => /proposals|host-turns\/|host-operations\//.test(path)),
    );
  }
});

test('work history groups one investigation delegation and keeps planner turns out of the primary list', async () => {
  const planning = '42345678-1234-4234-8234-123456789abc';
  const analysis = '52345678-1234-4234-8234-123456789abc';
  const unrelated = '62345678-1234-4234-8234-123456789abc';
  const origin = { operation, reportDigest: 'b'.repeat(64) };
  const operations = [planning, analysis].map((id, index) => ({
    id,
    requestDigest: String(index + 1).repeat(64),
    stage: index === 0 ? 'plan' : 'analysis',
    predecessor: origin,
    readiness: {
      claim: 'retained',
      prepared: 'available',
      request: 'available',
      acknowledgement: 'available',
      result: 'available',
    },
    state: 'completed',
    turn: 'turn-' + index,
  }));
  const summary = {
    kind: 'investigation-delegation-summary',
    taskId: 'change',
    scope: 'single-archive',
    advancing: false,
    state: 'completed',
    delegation: '72345678-1234-4234-8234-123456789abc',
    requestDigest: 'a'.repeat(64),
    origin,
    latestReport: { operation: analysis, reportDigest: 'c'.repeat(64) },
    currentOperation: null,
    lastOperation: operations[1],
    operations,
    ownerPresent: false,
    observedAt: '2026-01-01T10:00:00Z',
    issue: null,
  };
  const boundRecord = (entry, instructionPreview) =>
    workRecord(entry.id, {
      instructionPreview,
      requestDigest: entry.requestDigest,
      delegation: {
        id: summary.delegation,
        requestDigest: summary.requestDigest,
        stage: entry.stage,
        predecessor: entry.predecessor,
      },
    });
  const page = continuationPage('', 'en', {
    history: {
      records: [
        boundRecord(operations[0], 'Investigate the requirement in detail'),
        boundRecord(operations[1], 'Analyze the source findings'),
        workRecord(unrelated, { instructionPreview: 'Produce the final report' }),
        workRecord(operation, { instructionPreview: 'Keep ordinary work readable' }),
      ],
      investigationDelegation: summary,
      issues: [],
      truncated: false,
    },
  });
  await settled();
  assert.equal(page.get('work-history-delegation').hidden, false);
  const delegationNodes = descendants(page.get('work-history-delegation'));
  assert.ok(
    delegationNodes.some((node) => /Investigation ended · review findings/.test(node.textContent)),
  );
  assert.ok(delegationNodes.some((node) => /Review investigation findings/.test(node.textContent)));
  assert.equal(page.get('work-history-list').children.length, 2);
  const historyNodes = descendants(page.get('work-history-list'));
  assert.ok(historyNodes.some((node) => /Keep ordinary work readable/.test(node.textContent)));
  assert.ok(historyNodes.some((node) => /Produce the final report/.test(node.textContent)));
  assert.ok(!historyNodes.some((node) => /Investigate the requirement/.test(node.textContent)));
  assert.ok(!historyNodes.some((node) => /Analyze the source findings/.test(node.textContent)));
  assert.ok(
    delegationNodes.some((node) =>
      /Investigation steps and original records/.test(node.textContent),
    ),
  );
  for (const id of [planning, analysis])
    assert.ok(delegationNodes.some((node) => node.href === '/tasks/change/agent#operation=' + id));
  assert.ok(
    delegationNodes.some(
      (node) => node.href === '/tasks/change/investigation#operation=' + analysis,
    ),
  );
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('work history remains visible when an active delegation has no native record in this instance', async () => {
  const page = continuationPage('', 'en', {
    history: {
      records: [],
      investigationDelegation: {
        kind: 'investigation-delegation-summary',
        taskId: 'change',
        state: 'planning',
        scope: 'current-owner',
        advancing: true,
        operations: [],
        delegation: '72345678-1234-4234-8234-123456789abc',
        requestDigest: 'a'.repeat(64),
        origin: { operation, reportDigest: 'b'.repeat(64) },
        latestReport: null,
        currentOperation: null,
        lastOperation: null,
        ownerPresent: true,
        observedAt: '2026-01-01T10:00:00Z',
        issue: null,
      },
      issues: [],
      truncated: false,
    },
  });
  await settled();
  assert.equal(page.get('work-history').hidden, false);
  const delegationNodes = descendants(page.get('work-history-delegation'));
  assert.ok(delegationNodes.some((node) => /Preparing the investigation/.test(node.textContent)));
  assert.equal(page.get('work-history-list').children.length, 0);
  assert.ok(delegationNodes.some((node) => /system is continuing/.test(node.textContent)));
  assert.ok(delegationNodes.some((node) => node.href === '/tasks/change/work'));
  assert.ok(!delegationNodes.some((node) => node.href?.includes('/agent#operation=')));
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('requirement history preserves terminal and uncertain states and does not assert archive integrity', async () => {
  const states = ['completed', 'failed', 'interrupted', 'unknown', 'not-started', 'exited'];
  const records = states.map((state, index) =>
    workRecord(`${index}2345678-1234-4234-8234-123456789abc`, {
      purpose: 'requirement',
      instructionPreview: null,
      state,
      ...(state === 'exited' ? { kind: 'terminal' } : {}),
    }),
  );
  const page = continuationPage('', 'en', {
    history: {
      records,
      issues: [{ path: 'original-result', error: 'Retained output is damaged' }],
      truncated: false,
    },
  });
  await settled();
  const requests = page.requests.length;
  page.get('work-history-more').onclick();
  assert.equal(page.requests.length, requests);
  assert.match(page.get('work-history-coverage').textContent, /missing or could not be read/);
  for (const [index, card] of page.get('work-history-list').children.entries()) {
    const record = records[index],
      nodes = descendants(card);
    assert.ok(nodes.some((node) => node.dataset?.state === record.state));
    assert.equal(
      nodes.some((node) => node.href === '/tasks/change/agreement#proposalOperation=' + record.id),
      ['completed', 'failed', 'interrupted'].includes(record.state),
    );
    if (record.state === 'unknown')
      assert.ok(nodes.some((node) => /No confirmed outcome/.test(node.textContent)));
    if (record.kind === 'terminal')
      assert.ok(
        nodes.some((node) => node.href === '/tasks/change/continuation#operation=' + record.id),
      );
  }
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
  assert.ok(
    !page.requests.some(({ path }) => /proposals|host-turns\/|host-operations\//.test(path)),
  );
});

test('saved work remains reachable when direct AI is disabled or current context cannot load, while empty history adds no panel', async () => {
  const page = continuationPage('', 'zh-CN', {
    enabled: false,
    contextError: 'Context unavailable',
    history: {
      records: [workRecord(operation, { state: 'interrupted' })],
      issues: [],
      truncated: false,
    },
  });
  await settled();
  assert.equal(page.get('work-history').hidden, false);
  assert.equal(page.get('browser-host').hidden, true);
  assert.equal(page.get('copy').disabled, true);
  assert.ok(descendants(page.get('work-history-list')).some((n) => n.textContent === '回合中断'));
  const empty = continuationPage('');
  await settled();
  assert.equal(empty.get('work-history').hidden, true);
  assert.equal(empty.get('copy').disabled, false);
});

test('work history limits its initial list, discloses incomplete coverage and expands only already indexed records', async () => {
  const records = Array.from({ length: 7 }, (_, index) =>
    workRecord(`${index}2345678-1234-4234-8234-123456789abc`),
  );
  const page = continuationPage('', 'en', {
    history: { records, issues: [{ error: 'Unreadable record' }], truncated: true },
  });
  await settled();
  assert.equal(page.get('work-history-list').children.length, 5);
  assert.equal(page.get('work-history-more').hidden, false);
  assert.match(page.get('work-history-coverage').textContent, /available index only/);
  const before = page.requests.length;
  page.get('work-history-more').onclick();
  assert.equal(page.get('work-history-list').children.length, 7);
  assert.equal(page.get('work-history-more').hidden, true);
  assert.equal(page.requests.length, before);
});

test('late work history responses cannot replace a newer read and failed reads do not leave stale action links', async () => {
  const resolvers = [];
  const page = continuationPage('', 'en', {
    historyRead: () => new Promise((resolve) => resolvers.push(resolve)),
  });
  await settled();
  const refresh = page.get('work-history-refresh').onclick();
  await settled();
  resolvers[1]({
    ok: true,
    json: async () => ({ records: [workRecord(operation)], issues: [], truncated: false }),
  });
  await refresh;
  assert.equal(page.get('work-history-list').children.length, 1);
  resolvers[0]({ ok: false, json: async () => ({ error: 'Old failure' }) });
  await settled();
  assert.equal(page.get('work-history-list').children.length, 1);
  assert.doesNotMatch(page.get('work-history-coverage').textContent, /Old failure/);
  const next = page.get('work-history-refresh').onclick();
  await settled();
  assert.equal(page.get('work-history-list').children.length, 0);
  resolvers[2]({ ok: false, json: async () => ({ error: 'History unavailable' }) });
  await next;
  assert.equal(page.get('work-history-list').children.length, 0);
  assert.equal(page.get('work-history-refresh').disabled, false);
  assert.match(page.get('work-history-message').textContent, /Could not read earlier work/);
  assert.equal(page.get('copy').disabled, false);
});

test('invalid operation destinations are rejected without displaying navigation or hiding the read failure', async () => {
  const page = continuationPage('', 'en', {
    history: { records: [workRecord('../another-task')], issues: [], truncated: false },
  });
  await settled();
  assert.equal(page.get('work-history').hidden, false);
  assert.equal(page.get('work-history-list').children.length, 0);
  assert.match(page.get('work-history-coverage').textContent, /could not be verified/);
  assert.equal(page.get('copy').disabled, false);
});

test('prepared context exposes the saved next step, bounds long text and clears stale guidance on read failure', async () => {
  const next = '<b>Review the result</b> ' + '确认🙂'.repeat(80);
  const gateway = {
    recordedFocus: 'verify',
    checkpoint: { note: { summary: 'Implementation finished', next, blockers: [] } },
    changes: ['Inputs changed'],
  };
  const page = continuationPage('', 'en', gateway);
  await settled();
  assert.equal(page.get('work-intent').hidden, false);
  assert.equal(page.get('work-intent-stage').textContent, 'Working stage: Verify');
  assert.equal(page.get('work-intent-label').textContent, 'Recorded next step');
  assert.equal(Array.from(page.get('work-intent-next').textContent).length, 161);
  assert.equal(page.get('work-intent-full').textContent, next);
  assert.equal(page.get('work-intent-more').hidden, false);
  assert.equal(page.get('work-intent-drift').hidden, false);
  assert.equal(continuationRequests(page).length, 1);
  gateway.contextError = 'Read failed';
  await page.get('reload').onclick();
  assert.equal(page.get('work-intent').hidden, true);
  assert.equal(page.get('work-intent-next').textContent, '');
  assert.equal(page.get('copy').disabled, true);
});

test('fresh and locator-only contexts do not invent a saved next step', async () => {
  const fresh = continuationPage('#focus=contract');
  await settled();
  assert.equal(fresh.get('work-intent-label').textContent, 'Expected outcome');
  assert.equal(fresh.get('work-intent-next').textContent, fresh.originalTask.outcome);
  assert.equal(fresh.get('work-intent-more').hidden, true);
  const large = continuationPage('#focus=verify', 'en', { locatorOnly: true });
  await settled();
  assert.equal(large.get('work-intent').hidden, true);
  assert.equal(large.get('copy').disabled, false);
  const gateway = {
    locatorOnly: true,
    brief: true,
    recordedFocus: 'verify',
    checkpoint: { note: { next: 'Review the original records <b>literally</b>' } },
    changes: ['Inputs changed'],
  };
  const withBrief = continuationPage('', 'en', gateway);
  await settled();
  assert.equal(withBrief.get('work-intent').hidden, false);
  assert.equal(withBrief.get('work-intent-next').textContent, gateway.checkpoint.note.next);
  assert.equal(withBrief.get('work-intent-drift').hidden, false);
  gateway.contextError = 'Read failed';
  await withBrief.get('reload').onclick();
  assert.equal(withBrief.get('work-intent').hidden, true);
  assert.equal(withBrief.get('work-intent-next').textContent, '');
});

test('changing the copy-context stage survives reload and connection navigation without pinning the old stage', async () => {
  const page = continuationPage('#focus=build&scenario=sorting&feedback=issue-a');
  await settled();
  page.get('focus').value = 'verify';
  await page.get('focus').onchange();
  const saved = page.historyUrls.at(-1),
    fragment = saved.slice(saved.indexOf('#'));
  assert.match(saved, /focus=verify/);
  assert.match(saved, /scenario=sorting/);
  assert.match(saved, /feedback=issue-a/);
  assert.equal(page.get('connection-settings').href, '/tasks/change/connections' + fragment);
  const restored = continuationPage(fragment);
  await settled();
  assert.equal(restored.get('focus').value, 'verify');
  assert.match(continuationRequests(restored)[0].path, /focus=verify/);
  restored.get('focus').value = '';
  await restored.get('focus').onchange();
  assert.doesNotMatch(restored.historyUrls.at(-1), /focus=/);
  assert.ok(restored.requests.every((r) => !r.options.method || r.options.method === 'GET'));
});

test('work-item copy and AI gateway retain the selected declaration and real dependency handoff', async () => {
  const selection = { id: 'consumer', declarationDigest: '8'.repeat(64) },
    workItem = {
      selection,
      item: {
        id: 'consumer',
        title: 'Consumer fixture',
        outcome: 'Consume the interface',
        sources: ['web'],
        dependsOn: ['interface'],
      },
      dependencyHandoffs: [
        {
          item: { id: 'interface', title: 'Interface fixture' },
          state: 'handoff',
          applicability: 'current',
          note: {
            summary: 'Use contract fixture-v2',
            next: 'Inspect the error behavior',
            blockers: [],
          },
          contentTruncated: false,
        },
      ],
    };
  const page = continuationPage(
    '#workItem=consumer&workItemDigest=' + selection.declarationDigest,
    'en',
    { enabled: true, workItem },
  );
  await settled();
  assert.equal(page.get('copy').disabled, false);
  const query = new URLSearchParams(continuationRequests(page)[0].path.split('?')[1]);
  assert.deepEqual(JSON.parse(query.get('workItem')), selection);
  assert.match(page.get('browser-host').href, /workItem=consumer/);
  assert.match(page.get('browser-host').href, /workItemDigest=/);
  assert.ok(
    page
      .get('selected-work-item-dependencies')
      .children.some((node) => node.textContent === 'Use contract fixture-v2'),
  );
  assert.ok(
    page
      .get('selected-work-item-dependencies')
      .children.some((node) => node.textContent === 'Next: Inspect the error behavior'),
  );
  await page.get('copy').onclick();
  assert.deepEqual(
    JSON.parse(
      new URLSearchParams(continuationRequests(page).at(-1).path.split('?')[1]).get('workItem'),
    ),
    selection,
  );
});

test('previous investigation evidence survives work refresh, settings, native navigation, copy and terminal recovery without a write', async () => {
  const previous = { operation, reportDigest: 'b'.repeat(64) },
    hash = questionHash({ investigationPrevious: JSON.stringify(previous) }),
    page = continuationPage(hash, 'en', { enabled: true, pathname: '/tasks/change/work' });
  await settled();
  for (const url of [
    page.historyUrls.at(-1),
    page.get('connection-settings').href,
    page.get('browser-host').href,
  ]) {
    const query = new URLSearchParams(url.split('#')[1]);
    assert.deepEqual(JSON.parse(query.get('investigationPrevious')), previous);
    assert.deepEqual(JSON.parse(query.get('investigation')), questionSelection);
    assert.equal(query.has('token'), false);
  }
  const refreshed = continuationPage('#' + page.historyUrls.at(-1).split('#')[1], 'en', {
    pathname: '/tasks/change/work',
  });
  await settled();
  await refreshed.get('copy').onclick();
  refreshed.get('host').value = 'codex';
  refreshed.get('session').value = '11111111-1111-4111-8111-111111111111';
  await refreshed.get('host-prepare').onclick();
  await refreshed.get('host-copy').onclick();
  for (const { path } of [...page.requests, ...refreshed.requests].filter(({ path }) =>
    /\/api\/(continuation|host-continuation)\?/.test(path),
  ))
    assert.deepEqual(
      JSON.parse(new URLSearchParams(path.split('?')[1]).get('investigationPrevious')),
      previous,
    );
  assert.deepEqual(refreshed.copied, ['Prepared context for discover', 'original-fixture-command']);
  const retained = [...refreshed.storage].find(([key]) =>
    key.startsWith('clinx-host-continuation:'),
  );
  assert.ok(
    retained[0].includes(
      ':investigationPrevious:' + previous.operation + ':' + previous.reportDigest,
    ),
  );
  assert.deepEqual(JSON.parse(retained[1]).investigationPrevious, previous);
  const restored = continuationPage(hash, 'en', {
    pathname: '/tasks/change/work',
    saved: [retained],
  });
  await settled();
  assert.equal(restored.get('operation').value, operation);
  const changedHash = questionHash({
      investigationPrevious: JSON.stringify({ ...previous, reportDigest: 'c'.repeat(64) }),
    }),
    other = continuationPage(changedHash, 'en', {
      pathname: '/tasks/change/work',
      saved: [retained],
    });
  await settled();
  assert.equal(other.get('operation').value, '');
  for (const value of [undefined, null, false, 0, { ...previous, reportDigest: 'c'.repeat(64) }]) {
    const saved = JSON.parse(retained[1]);
    if (value === undefined) delete saved.investigationPrevious;
    else saved.investigationPrevious = value;
    const mismatched = continuationPage(hash, 'en', {
      pathname: '/tasks/change/work',
      saved: [[retained[0], JSON.stringify(saved)]],
    });
    await settled();
    assert.equal(mismatched.get('operation').value, '');
  }
  assert.ok(
    [...page.requests, ...refreshed.requests, ...restored.requests, ...other.requests].every(
      ({ options }) => !options.method || options.method === 'GET',
    ),
  );
});

test('investigation copy and terminal previews reject missing, falsy, extra and changed previous evidence', async () => {
  const previous = { operation, reportDigest: 'b'.repeat(64) },
    hash = questionHash({ investigationPrevious: JSON.stringify(previous) });
  for (const value of [
    undefined,
    null,
    false,
    0,
    { operation },
    { ...previous, reportDigest: 'c'.repeat(64) },
    { ...previous, extra: true },
  ]) {
    const page = continuationPage(
      hash,
      'en',
      value === undefined ? { omitPrevious: true } : { investigationPrevious: value },
    );
    await settled();
    assert.equal(page.get('copy').disabled, true);
    assert.match(page.get('message').textContent, /does not preserve the investigation/);
    assert.equal(page.copied.length, 0);
    const terminal = continuationPage(
      hash,
      'en',
      value === undefined ? { omitTerminalPrevious: true } : { terminalPrevious: value },
    );
    await settled();
    terminal.get('host').value = 'codex';
    terminal.get('session').value = '11111111-1111-4111-8111-111111111111';
    await terminal.get('host-prepare').onclick();
    assert.equal(terminal.get('host-copy').disabled, true);
    assert.equal(terminal.get('host-command').value, '');
    assert.match(terminal.get('host-message').textContent, /does not preserve the investigation/);
    assert.ok(
      ![...terminal.storage.keys()].some((key) => key.startsWith('clinx-host-continuation:')),
    );
  }
  for (const value of [null, false, 0, previous]) {
    const injected = continuationPage(questionHash(), 'en', { investigationPrevious: value });
    await settled();
    assert.equal(injected.get('copy').disabled, true);
    assert.match(injected.get('message').textContent, /does not preserve the investigation/);
  }
});

const requirementReport = { operation, reportDigest: 'e'.repeat(64) };
const requirementHash = (reference = requirementReport) =>
  '#' +
  new URLSearchParams({
    purpose: 'requirement',
    focus: 'contract',
    requirementInvestigation: JSON.stringify(reference),
  });

test('requirement evidence survives copy, native navigation and terminal preparation without implying external adoption', async () => {
  for (const locale of ['en', 'zh-CN']) {
    const page = continuationPage(requirementHash(), locale, {
      enabled: true,
      pathname: '/tasks/change/work',
    });
    await settled();
    assert.equal(page.get('copy').disabled, false);
    assert.equal(page.get('focus').value, 'contract');
    assert.match(page.get('copy').textContent, /requirement understanding|需求理解/);
    for (const url of [
      page.historyUrls.at(-1),
      page.get('connection-settings').href,
      page.get('browser-host').href,
    ]) {
      const query = new URLSearchParams(url.split('#')[1]);
      assert.equal(query.get('purpose'), 'requirement');
      assert.deepEqual(JSON.parse(query.get('requirementInvestigation')), requirementReport);
      assert.equal(query.has('investigation'), false);
      assert.equal(query.has('investigationPrevious'), false);
    }
    await page.get('copy').onclick();
    assert.equal(page.get('copy-results').href, '/tasks/change/agreement');
    assert.match(
      page.get('copy-next').children.at(-1).textContent,
      /cannot currently be imported or adopted|不能导入或采用外部回复/,
    );
    assert.doesNotMatch(
      page
        .get('copy-next')
        .children.map((child) => child.textContent)
        .join('\n'),
      /division of work|work-item|拆分建议|粘贴.*JSON/,
    );
    page.get('host').value = 'codex';
    page.get('session').value = '11111111-1111-4111-8111-111111111111';
    await page.get('host-prepare').onclick();
    await page.get('host-copy').onclick();
    assert.equal(page.get('host-copy').disabled, false);
    assert.deepEqual(page.copied, ['Prepared context for contract', 'original-fixture-command']);
    for (const { path, options } of page.requests) {
      assert.ok(!options.method || options.method === 'GET');
      assert.doesNotMatch(path, /adoption|\/start|\/reply/);
      if (/\/api\/(continuation|host-continuation)\?/.test(path)) {
        const query = new URLSearchParams(path.split('?')[1]);
        assert.deepEqual(JSON.parse(query.get('requirementInvestigation')), requirementReport);
        assert.equal(query.get('purpose'), 'requirement');
      }
    }
    const retained = [...page.storage].find(([key]) => key.startsWith('clinx-host-continuation:'));
    assert.ok(retained[0].includes(':requirementInvestigation:' + operation));
    assert.deepEqual(JSON.parse(retained[1]).requirementInvestigation, requirementReport);
    const restored = continuationPage(requirementHash(), locale, {
      pathname: '/tasks/change/work',
      saved: [retained],
    });
    await settled();
    assert.equal(restored.get('operation').value, operation);
    const different = continuationPage(
      requirementHash({ ...requirementReport, reportDigest: 'f'.repeat(64) }),
      locale,
      { pathname: '/tasks/change/work', saved: [retained] },
    );
    await settled();
    assert.equal(different.get('operation').value, '');
  }
});

test('requirement context and terminal previews reject dropped or changed report bindings', async () => {
  for (const value of [
    undefined,
    null,
    false,
    0,
    { operation },
    { ...requirementReport, reportDigest: 'f'.repeat(64) },
    { ...requirementReport, extra: true },
  ]) {
    const page = continuationPage(
      requirementHash(),
      'en',
      value === undefined ? { omitRequirement: true } : { requirementInvestigation: value },
    );
    await settled();
    assert.equal(page.get('copy').disabled, true);
    assert.equal(page.get('browser-host').href, undefined);
    assert.match(page.get('message').textContent, /does not preserve the proposal purpose/);
    assert.deepEqual(page.copied, []);
    const terminal = continuationPage(
      requirementHash(),
      'en',
      value === undefined ? { omitTerminalRequirement: true } : { terminalRequirement: value },
    );
    await settled();
    terminal.get('host').value = 'codex';
    terminal.get('session').value = '11111111-1111-4111-8111-111111111111';
    await terminal.get('host-prepare').onclick();
    assert.equal(terminal.get('host-copy').disabled, true);
    assert.equal(terminal.get('host-command').value, '');
    assert.match(
      terminal.get('host-message').textContent,
      /does not preserve the proposal purpose/,
    );
    assert.ok(
      ![...terminal.storage.keys()].some((key) => key.startsWith('clinx-host-continuation:')),
    );
    assert.ok(
      [...page.requests, ...terminal.requests].every(
        ({ options }) => !options.method || options.method === 'GET',
      ),
    );
  }
  const gateway = { enabled: true },
    changed = continuationPage(requirementHash(), 'en', gateway);
  await settled();
  assert.equal(changed.get('copy').disabled, false);
  gateway.omitRequirement = true;
  await changed.get('copy').onclick();
  assert.deepEqual(changed.copied, []);
  assert.equal(changed.get('copy').disabled, true);
  assert.equal(changed.get('browser-host').href, undefined);
});

test('requirement report selection is opt-in and rejects mixed links without polluting ordinary work', async () => {
  for (const suffix of [
    'scenario=sample',
    'feedback=sample',
    'workItem=sample',
    'investigation=' + encodeURIComponent(JSON.stringify(questionSelection)),
    'investigationPrevious=' + encodeURIComponent(JSON.stringify(requirementReport)),
    'requirementInvestigation=' + encodeURIComponent(JSON.stringify(requirementReport)),
  ]) {
    const mixed = continuationPage(requirementHash() + '&' + suffix);
    await settled();
    assert.equal(continuationRequests(mixed).length, 0);
    assert.equal(mixed.get('copy').disabled, true);
    assert.equal(mixed.get('browser-host').href, undefined);
  }
  for (const hash of ['', '#purpose=work-items', questionHash()]) {
    const injected = continuationPage(hash, 'en', {
      requirementInvestigation: requirementReport,
    });
    await settled();
    assert.equal(injected.get('copy').disabled, true);
    assert.match(injected.get('message').textContent, /does not preserve/);
  }
  const ordinary = continuationPage('', 'en', { enabled: true });
  await settled();
  await ordinary.get('copy').onclick();
  ordinary.get('host').value = 'codex';
  ordinary.get('session').value = '11111111-1111-4111-8111-111111111111';
  await ordinary.get('host-prepare').onclick();
  assert.equal(ordinary.get('host-copy').disabled, false);
  for (const { path } of ordinary.requests) {
    const query = new URLSearchParams(path.split('?')[1]);
    assert.equal(query.has('purpose'), false);
    assert.equal(query.has('requirementInvestigation'), false);
  }
  assert.equal(ordinary.get('copy-results').href, '/tasks/change/results');
});

test('portable fallback keeps exact native work intent and never prepares a replacement request', async () => {
  const continuation = {
    delivery: operation,
    requestDigest: 'b'.repeat(64),
    operation,
    digest: 'c'.repeat(64),
  };
  for (const hash of [
    'repair=' + operation,
    'inquiry=' + operation,
    'delivery=' + operation,
    'delivery=prepare&focus=build',
    'delivery=prepare&focus=build&deliveryContinuation=' +
      encodeURIComponent(JSON.stringify(continuation)),
    'deliveryContinuation=not-json',
    'delivery=prepare&deliveryContinuation=&deliveryContinuation=%7B%7D&unexpected=retained',
    'repair=&repair=invalid&inquiry=invalid&operation=' + operation,
    'inquiry=&inquiry=invalid&focus=build&focus=verify',
  ]) {
    for (const enabled of [false, true]) {
      const page = continuationPage('#token=fixture-token&' + hash, 'en', {
        enabled,
        saved: [
          [
            'clinx-host-continuation:/tasks/change/continuation',
            JSON.stringify({ host: 'claude', session: operation, id: operation }),
          ],
        ],
      });
      await settled();
      const expected = [...new URLSearchParams(hash)];
      assert.match(page.get('message').textContent, /no replacement request was prepared/);
      assert.equal(page.get('copy').disabled, true);
      assert.equal(page.get('copy-gateway').hidden, true);
      assert.equal(page.get('host-prepare').disabled, true);
      assert.equal(page.get('host-copy').disabled, true);
      assert.equal(page.get('browser-host').href, undefined);
      assert.equal(page.get('original-work').hidden, false);
      assert.ok(page.get('original-work').href.startsWith('/tasks/change/agent#'));
      assert.equal(page.get('session').value, '');
      assert.equal(page.get('operation').value, '');
      for (const field of ['focus', 'scenario', 'feedback'])
        assert.equal(page.get(field).disabled, true);
      for (const href of [
        page.get('original-work').href,
        page.get('connection-settings').href,
        page.historyUrls.at(-1),
      ]) {
        const query = new URLSearchParams(href.split('#')[1]);
        assert.deepEqual([...query], expected);
        assert.equal(query.has('token'), false);
      }
      await page.get('copy').onclick();
      await page.get('host-prepare').onclick();
      await page.get('host-copy').onclick();
      await page.get('reload').onclick();
      for (const field of ['focus', 'scenario', 'feedback']) {
        page.get(field).value = field === 'focus' ? 'verify' : 'different';
        await page.get(field).onchange();
      }
      assert.deepEqual(
        [...new URLSearchParams(page.get('original-work').href.split('#')[1])],
        expected,
        'Selector edits cannot silently replace native work with ordinary context',
      );
      assert.equal(page.requests.length, 0);
      assert.deepEqual(page.copied, []);
    }
  }
});

test('native previous work cannot silently become a new request on the context-copy fallback', async () => {
  const previous = { id: operation, digest: 'b'.repeat(64) };
  for (const enabled of [false, true]) {
    const hash = new URLSearchParams({
      token: 'fixture-token',
      scenario: 'consumer-path',
      focus: 'discover',
      previous: JSON.stringify(previous),
      verification: JSON.stringify({
        receipt: '.clinx/runs/' + operation + '/receipt.json',
        claim: 'local',
        digest: 'c'.repeat(64),
      }),
    }).toString();
    const page = continuationPage('#' + hash, 'en', { pathname: '/tasks/change/work', enabled });
    await settled();
    assert.match(page.get('message').textContent, /pinned to original AI work/);
    assert.match(page.get('message').textContent, /no replacement request was prepared/);
    assert.equal(page.get('copy').disabled, true);
    assert.equal(page.get('copy-gateway').hidden, true);
    assert.equal(page.get('host-prepare').disabled, true);
    assert.equal(page.get('host-copy').disabled, true);
    assert.equal(page.get('browser-host').href, undefined);
    assert.equal(page.get('original-work').hidden, false);
    assert.ok(page.get('original-work').href.startsWith('/tasks/change/agent#'));
    for (const url of [
      page.get('original-work').href,
      page.get('connection-settings').href,
      page.historyUrls.at(-1),
    ]) {
      const query = new URLSearchParams(url.split('#')[1]);
      assert.deepEqual(JSON.parse(query.get('previous')), previous);
      assert.equal(query.get('scenario'), 'consumer-path');
      assert.equal(query.get('focus'), 'discover');
      assert.equal(query.has('verification'), true);
      assert.equal(query.has('token'), false);
    }
    await page.get('copy').onclick();
    await page.get('host-prepare').onclick();
    await page.get('host-copy').onclick();
    await page.get('reload').onclick();
    assert.equal(page.requests.length, 0);
    assert.deepEqual(page.copied, []);
    assert.equal(page.get('copy-results').hidden, true);
  }
});

test('malformed or repeated native previous selections remain rejected through refresh and explicit focus changes', async () => {
  const valid = JSON.stringify({ id: operation, digest: 'b'.repeat(64) });
  for (const previous of [
    ['null'],
    ['false'],
    ['0'],
    [''],
    ['{}'],
    ['[]'],
    ['not-json'],
    [JSON.stringify({ id: operation, digest: 'bad' })],
    [JSON.stringify({ id: operation, digest: 'b'.repeat(64), extra: true })],
    [valid, valid],
  ]) {
    const hash = new URLSearchParams({ scenario: 'consumer-path', focus: 'discover' });
    for (const value of previous) hash.append('previous', value);
    const page = continuationPage('#' + hash, 'zh-CN', { pathname: '/tasks/change/work' });
    await settled();
    assert.match(page.get('message').textContent, /原工作选择无效/);
    assert.equal(page.get('original-work').hidden, true);
    assert.equal(page.get('original-work').href, undefined);
    assert.equal(page.get('copy').disabled, true);
    assert.deepEqual(
      new URLSearchParams(page.historyUrls.at(-1).split('#')[1]).getAll('previous'),
      previous,
    );
    page.get('focus').value = 'verify';
    await page.get('focus').onchange();
    await page.get('reload').onclick();
    await page.get('copy').onclick();
    assert.equal(page.requests.length, 0);
    assert.match(page.get('message').textContent, /原工作选择无效/);
    assert.equal(page.get('copy').disabled, true);
    assert.deepEqual(
      new URLSearchParams(page.historyUrls.at(-1).split('#')[1]).getAll('previous'),
      previous,
    );
  }
});

test('a pinned native fallback cannot restore or inspect an unrelated terminal operation', async () => {
  const previous = { id: operation, digest: 'b'.repeat(64) };
  const other = '87654321-4321-4321-8321-cba987654321';
  const page = continuationPage(
    '#' +
      new URLSearchParams({
        previous: JSON.stringify(previous),
        operation: other,
        scenario: 'consumer-path',
      }),
    'en',
    {
      pathname: '/tasks/change/work',
      saved: [
        [
          'clinx-host-continuation:/tasks/change/work',
          JSON.stringify({ host: 'claude', session: other, id: other }),
        ],
      ],
    },
  );
  await settled();
  assert.equal(page.requests.length, 0);
  assert.equal(page.get('session').value, '');
  assert.equal(page.get('operation').value, '');
  assert.equal(page.get('host-prepare').disabled, true);
  assert.deepEqual(
    JSON.parse(new URLSearchParams(page.get('original-work').href.split('#')[1]).get('previous')),
    previous,
  );
});

test('copy, native gateway, connection return and terminal preparation retain the inspected feedback bytes', async () => {
  const selection = { sequence: 1, digest: 'a'.repeat(64) },
    page = continuationPage(
      '#' +
        new URLSearchParams({ feedback: 'issue-a', feedbackSelection: JSON.stringify(selection) }),
      'en',
      { enabled: true },
    );
  await settled();
  for (const route of [
    page.get('browser-host').href,
    page.get('connection-settings').href,
    page.historyUrls.at(-1),
  ])
    assert.deepEqual(
      JSON.parse(new URLSearchParams(route.split('#')[1]).get('feedbackSelection')),
      selection,
    );
  await page.get('copy').onclick();
  assert.deepEqual(
    JSON.parse(
      new URLSearchParams(continuationRequests(page).at(-1).path.split('?')[1]).get(
        'feedbackSelection',
      ),
    ),
    selection,
  );
  page.get('host').value = 'codex';
  page.get('session').value = operation;
  await page.get('host-prepare').onclick();
  assert.equal(page.get('host-copy').disabled, false);
  const retained = JSON.parse(
    page.storage.get('clinx-host-continuation:/tasks/change/continuation'),
  );
  assert.deepEqual(retained.feedbackSelection, selection);
  assert.ok(page.requests.every(({ options }) => !options.method || options.method === 'GET'));
});

test('copy context rejects orphaned, duplicate, malformed or purpose-mixed feedback selections without a fallback read', async () => {
  const selection = JSON.stringify({ sequence: 1, digest: 'a'.repeat(64) }),
    valid = 'feedback=issue-a&feedbackSelection=' + encodeURIComponent(selection);
  for (const hash of [
    'feedbackSelection=' + encodeURIComponent(selection),
    valid + '&feedbackSelection=' + encodeURIComponent(selection),
    'feedback=issue-a&feedbackSelection=%7B%7D',
    valid + '&purpose=requirement',
  ]) {
    const page = continuationPage('#' + hash);
    await settled();
    assert.equal(continuationRequests(page).length, 0, hash);
    assert.equal(page.get('copy').disabled, true, hash);
  }
});
