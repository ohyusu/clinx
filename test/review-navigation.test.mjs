import test from 'node:test';
import assert from 'node:assert/strict';
import { workbenchShell } from '../dist/review-design.js';

const page = '<!doctype html><html><style></style><body><main>Task content</main></body></html>';
const base = '/tasks/example';

test('global work navigation remains stable inside tasks and creation respects the editing profile', () => {
  const globalLinks = (html) => links(html.match(/<nav class="wb-nav"[^>]*>([\s\S]*?)<\/nav>/)[1]);
  for (const section of ['/', '/agreement', '/work', '/results', '/team']) {
    const html = workbenchShell(page, {
      locale: 'zh-CN',
      base,
      section,
      workspace: true,
      taskWrites: true,
    });
    const global = globalLinks(html);
    assert.deepEqual(
      global.slice(0, 3).map(({ href, label }) => [href, label]),
      [
        ['/#new', '新建工作'],
        ['/', '我的工作'],
        ['/team', '团队协作'],
      ],
    );
    assert.equal(
      global.some(({ href }) => href === base + '/work'),
      false,
    );
    assert.match(html, /<nav class="wb-primary-nav" aria-label="当前工作导航">/);
    assert.ok(html.indexOf('class="wb-taskbar"') > html.indexOf('</aside>'));
  }
  const readonly = workbenchShell(page, {
    locale: 'en',
    base: '',
    section: '/',
    workspace: true,
    taskWrites: false,
  });
  assert.equal(
    globalLinks(readonly).some(({ href }) => href === '/#new'),
    false,
  );
  assert.doesNotMatch(readonly, /class="wb-taskbar"/);
});

function navigation(section = '/', locale = 'zh-CN', options = {}) {
  const html = workbenchShell(page, { locale, base, section, workspace: true, ...options });
  const global = html.match(/<aside class="wb-sidebar">([\s\S]*?)<\/aside>/)[1];
  const local = html.match(/<div class="wb-taskbar">([\s\S]*?)<div id="wb-content"/)?.[1] ?? '';
  return global + local;
}

function links(html) {
  return [
    ...html.matchAll(
      /<a class="wb-nav-item[^\"]*" href="([^\"]+)"([^>]*)>[\s\S]*?<span>([^<]+)<\/span><\/a>/g,
    ),
  ].map(([, href, attributes, label]) => ({
    href,
    label,
    current: attributes.includes('aria-current="page"'),
  }));
}

function group(html, name) {
  const match = html.match(
    new RegExp(
      `<details class="wb-nav-group" data-nav-group="${name}"([^>]*)>([\\s\\S]*?)<\\/details>`,
    ),
  );
  assert.ok(match, `Navigation group ${name} is available`);
  return { open: /\bopen\b/.test(match[1]), html: match[2] };
}

test('task-local navigation gives one work entry while retaining brief, collaboration and detailed tools', () => {
  for (const [locale, label] of [
    ['zh-CN', '当前工作'],
    ['en', 'Current work'],
  ]) {
    const html = navigation('/', locale);
    const primary = html.match(/<nav class="wb-primary-nav"[^>]*>([\s\S]*?)<\/nav>/)[1];
    assert.deepEqual(
      links(primary).map((link) => [link.href, link.label]),
      [[base + '/', label]],
    );
    assert.deepEqual(
      links(html)
        .filter((link) => link.current)
        .map((link) => link.href),
      [base + '/'],
    );
    const details = group(html, 'delivery-details');
    assert.equal(details.open, false);
    assert.deepEqual(
      links(details.html).map((link) => link.href),
      [
        base + '/agreement',
        base + '/team',
        base + '/',
        base + '/work',
        base + '/results',
        base + '/scenarios',
        base + '/plan',
        base + '/observations',
      ],
    );
    const settings = group(html, 'workspace-settings');
    assert.equal(settings.open, false);
    assert.deepEqual(
      links(settings.html).map((link) => link.href),
      ['/checks', base + '/connections', '/workspace'],
    );
  }
});

test('one work entry stays selected across progress, questions and results without requiring native execution', () => {
  for (const section of ['/', '/work', '/agent', '/continuation', '/results', '/investigation']) {
    const nav = navigation(section, 'en', { nativeTurns: true });
    const work = links(nav).find((link) => link.label === 'Current work');
    assert.equal(work.href, base + '/', 'the script-free fallback remains a readable task record');
    assert.equal(work.current, true);
    assert.match(nav, /id="wb-task-current" data-work-entry-base="\/tasks\/example"/);
    assert.match(nav, /id="wb-task-results"/, 'the precise result link remains available in tools');
  }
  const fixed = links(
    navigation('/agent', 'en', { base: '', workspace: false, nativeTurns: true }),
  );
  assert.equal(fixed.find((link) => link.label === 'Current work').href, '/');
  const fallback = links(navigation('/agent', 'en', { nativeTurns: false }));
  assert.equal(fallback.find((link) => link.label === 'Current work').href, base + '/');
});

test('detailed routes name the active tool without opening a popover over the page', () => {
  for (const [section, selected] of [
    ['/scenarios', '/scenarios'],
    ['/plan', '/plan'],
    ['/observations', '/observations'],
    ['/attachment', '/observations'],
    ['/scenario-observations', '/observations'],
  ]) {
    const html = navigation(section);
    assert.equal(group(html, 'delivery-details').open, false, section);
    const selectedLabel = links(html).find((link) => link.current).label;
    assert.ok(
      group(html, 'delivery-details').html.includes(
        '<summary>资料与工具 · ' + selectedLabel + '</summary>',
      ),
    );
    assert.equal(group(html, 'workspace-settings').open, false, section);
    assert.deepEqual(
      links(html)
        .filter((link) => link.current)
        .map((link) => link.href),
      [base + selected],
      section,
    );
  }
});

test('work views share one selected entry while diagnostic routes name the relevant tool', () => {
  for (const [section, selected] of [
    ['/agreement', '/agreement'],
    ['/work', '/'],
    ['/continuation', '/'],
    ['/results', '/'],
    ['/execution', '/results'],
    ['/agent', '/'],
    ['/comparison', '/results'],
    ['/diagnostic-comparison', '/results'],
  ]) {
    const html = navigation(section);
    assert.equal(group(html, 'delivery-details').open, false, section);
    assert.deepEqual(
      links(html)
        .filter((link) => link.current)
        .map((link) => link.href),
      [base + selected],
      section,
    );
  }
});

test('workspace settings expand on their own pages while workspace root stays focused on requirements', () => {
  for (const section of ['/sources', '/checks', '/connections', '/workspace', '/', '/new']) {
    const html = navigation(section, 'en', { base: '' });
    assert.doesNotMatch(html, /wb-primary-nav|data-nav-group="delivery-details"/);
    const settings = group(html, 'workspace-settings');
    assert.equal(
      settings.open,
      ['/sources', '/checks', '/connections', '/workspace'].includes(section),
      section,
    );
    assert.deepEqual(
      links(html)
        .filter((link) => link.current)
        .map((link) => link.href),
      [section === '/new' ? '/#new' : section],
    );
  }
});

test('single-task review preserves navigable details without adding unavailable workspace settings', () => {
  const html = navigation('/attachment', 'zh-CN', { base: '', workspace: false });
  assert.doesNotMatch(html, /data-nav-group="workspace-settings"|个人工作/);
  assert.equal(group(html, 'delivery-details').open, false);
  assert.deepEqual(
    links(html)
      .filter((link) => link.current)
      .map((link) => link.href),
    ['/observations'],
  );
  assert.deepEqual(
    links(html).map((link) => link.href),
    ['/', '/agreement', '/team', '/', '/work', '/results', '/scenarios', '/plan', '/observations'],
  );
  assert.match(html, /<summary>资料与工具 · [^<]+<\/summary>/);
  const shell = workbenchShell(page, {
    locale: 'zh-CN',
    base: '',
    section: '/attachment',
    workspace: false,
  });
  assert.match(shell, /<body class="clinx-app wb-fixed-task">/);
  assert.doesNotMatch(html, /<script|\son\w+=|tabindex="-1"/);
});

test('team navigation distinguishes workspace delivery work from task collaboration and activates only its exact scope', () => {
  for (const [locale, taskLabel, workspaceLabel] of [
    ['zh-CN', '团队协作', '团队协作'],
    ['en', 'Team collaboration', 'Team'],
  ]) {
    for (const options of [
      { base, workspace: true },
      { base: '', workspace: true },
      { base: '', workspace: false },
    ]) {
      const taskScoped = options.base !== '' || !options.workspace;
      const html = navigation('/team', locale, options);
      const activeHref = options.base + '/team';
      const expected = [
        ...(options.workspace
          ? [{ href: '/team', label: workspaceLabel, current: !taskScoped }]
          : []),
        ...(taskScoped ? [{ href: activeHref, label: taskLabel, current: true }] : []),
      ];
      assert.deepEqual(
        links(html).filter((link) => link.href.endsWith('/team')),
        expected,
      );
      assert.deepEqual(
        links(html).filter((link) => link.current),
        [{ href: activeHref, label: taskScoped ? taskLabel : workspaceLabel, current: true }],
      );
      if (taskScoped) assert.equal(group(html, 'delivery-details').open, false);
      else assert.doesNotMatch(html, /wb-primary-nav|data-nav-group="delivery-details"/);
      if (options.workspace) assert.equal(group(html, 'workspace-settings').open, false);
      else assert.doesNotMatch(html, /data-nav-group="workspace-settings"/);

      const shell = workbenchShell(page, { locale, section: '/team', ...options });
      if (taskScoped) {
        assert.ok(
          shell.includes('href="' + options.base + '/" data-title-source="team-task-title"'),
        );
        assert.match(shell, /id="wb-task-context"/);
      } else {
        assert.doesNotMatch(shell, /id="wb-task-context"|data-title-source="team-task-title"/);
      }
      assert.ok(
        shell.includes(
          '<strong aria-current="page">' + (taskScoped ? taskLabel : workspaceLabel) + '</strong>',
        ),
      );
    }
  }
});

test('breadcrumbs keep the selected task and a task-scoped return path without embedding metadata', () => {
  for (const [section, source] of [
    ['/', 'task-title'],
    ['/results', 'results-title'],
    ['/continuation', 'continue-task'],
    ['/work', 'host-task-title'],
    ['/execution', 'title'],
    ['/team', 'team-task-title'],
  ]) {
    const html = workbenchShell(page, { locale: 'zh-CN', base, section, workspace: true });
    assert.match(html, /id="wb-task-context" class="wb-task-context" href="\/tasks\/example\/"/);
    assert.ok(html.includes(`data-title-source="${source}"`));
    assert.match(html, />example<\/a>/);
    assert.match(html, /aria-label="当前位置"/);
    assert.doesNotMatch(
      html.match(/<nav class="wb-breadcrumb"[^>]*>([\s\S]*?)<\/nav>/)[1],
      /本地连接|wb-local-dot|研发工作空间/,
    );
  }
  const fixed = workbenchShell(page, {
    locale: 'en',
    base: '',
    section: '/results',
    workspace: false,
  });
  assert.match(
    fixed,
    /id="wb-task-context" class="wb-task-context" href="\/" data-title-source="results-title">Current requirement</,
  );
  assert.doesNotMatch(fixed, /class="wb-workspace-crumb"/);
  const workspace = workbenchShell(page, { locale: 'en', base: '', section: '/', workspace: true });
  assert.doesNotMatch(workspace, /id="wb-task-context"|class="wb-workspace-crumb"/);
});

test('shell navigation indicates location without claiming stage completion or inventing a next action', () => {
  for (const section of ['/', '/agreement', '/work', '/scenarios', '/results']) {
    for (const locale of ['en', 'zh-CN']) {
      const html = workbenchShell(page, { locale, base, section, workspace: true });
      assert.match(html, /id="wb-task-context"/);
      assert.match(html, /aria-current="page"/);
      assert.doesNotMatch(html, /id="wb-flow-strip"|aria-current="step"|is-done|data-flow-next/);
      assert.match(html, /Task content/);
      assert.equal(html.includes('clinx-app wb-task-overview'), section === '/');
    }
  }
});
