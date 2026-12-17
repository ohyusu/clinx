import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { digest } from '../dist/identity.js';
import { serve } from '../dist/server.js';
import { personal, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const editor = `import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
let input='';for await(const chunk of process.stdin)input+=chunk;
const {links,root,writable}=JSON.parse(input);
if(process.cwd()!==root || writable.join(',')!=='title.txt,@api/record.json')throw Error('Wrong edit scope');
const file=id=>links.find(link=>link.id===id).root;
const item=JSON.parse(readFileSync(join(file('guide'),'template.json'),'utf8'));
writeFileSync('title.txt',item.title);
writeFileSync(join(file('api'),'record.json'),JSON.stringify(item));`;

async function fixture(t) {
  const { database, dir, api } = await personal(t);
  const base = realpathSync(temp(t));
  const project = (name) => {
    const path = join(base, name, 'app');
    mkdirSync(path, { recursive: true });
    return path;
  };
  const root = project('client'),
    service = project('service'),
    reference = project('read-only');
  const location = join(base, 'linked.json');
  const put = (parent, name, data) => writeFileSync(join(parent, name), data);
  const content = (parent, name) => readFileSync(join(parent, name), 'utf8');
  put(root, 'title.txt', 'Old');
  put(root, 'settings.json', '{}');
  put(root, 'edit.mjs', editor);
  put(root, 'output.json', '{}');
  put(service, 'record.json', '{}');
  put(reference, 'template.json', '{"title":"Spring","kept":true}');
  put(
    root,
    'build.mjs',
    `import {readFileSync,writeFileSync} from 'node:fs';
const record=JSON.parse(readFileSync(` +
      JSON.stringify(join(service, 'record.json')) +
      `,'utf8'));
if(record.title!==readFileSync('title.txt','utf8'))throw Error('Projects disagree');
writeFileSync('output.json',JSON.stringify(record));`,
  );
  let hits = 0;
  const server = createServer((req, res) => {
    if (req.url !== '/record') return res.writeHead(404).end();
    hits++;
    return res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(content(root, 'output.json'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const tool = (file) => ({
    executable: process.execPath,
    args: [file],
    inputs: [file],
    timeoutMs: 10000,
  });
  const checks = [
    {
      id: 'record-title',
      category: 'required',
      when: '读取标题',
      expect: 'Spring',
      subject: 'api',
      method: 'automated',
    },
    {
      id: 'record-kept',
      category: 'protect',
      when: '读取保留标记',
      expect: '仍然有效',
      subject: 'api',
      method: 'automated',
    },
  ];
  const links = [
    { id: 'api', root: service },
    { id: 'guide', root: reference },
  ];
  const profile = {
    title: '跨工程更新标题',
    checks,
    combinations: [
      {
        id: 'record-local',
        environment: '本机',
        consumer: '记录页',
        data: '样例',
        checks: checks.map((c) => c.id),
      },
    ],
    plan: {
      root,
      links,
      writable: ['title.txt', '@api/record.json', 'output.json'],
      host: { ...tool('edit.mjs'), host: 'command' },
      buildCommand: tool('build.mjs'),
      build: {
        label: '记录',
        summary: '标题和保留标记',
        configuration: 'settings.json',
        components: [
          {
            id: 'record',
            source: ['title.txt', '@api/record.json', '@guide/template.json'],
            artifact: 'output.json',
            recipe: 'build.mjs',
          },
        ],
      },
      probes: [
        {
          combination: 'record-local',
          base: 'http://127.0.0.1:' + server.address().port,
          bindings: [{ kind: 'asset', id: 'record', path: '/record' }],
          tests: checks.map((c, i) => ({
            kind: 'http',
            check: c.id,
            path: '/record',
            status: 200,
            assertions: [{ field: [i ? 'kept' : 'title'], is: i ? true : 'Spring' }],
          })),
        },
      ],
    },
  };
  writeFileSync(location, JSON.stringify(profile), { mode: 0o600 });
  const workspace = await serve({
    db: database,
    project: 'local',
    team: false,
    roots: [root, service, reference],
    personal: { state: dir },
    delivery: { profile: location, scope: dir },
  });
  t.after(() => workspace.close());
  const browser = await chromium.launch({ executablePath });
  const errors = [],
    posts = [];
  t.after(async () => {
    await browser.close();
    assert.deepEqual(errors, []);
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.method() === 'POST') posts.push(new URL(r.url()).pathname);
  });
  await page.goto(workspace.url);
  const writes = () => posts.filter((p) => p.endsWith('/begin') || p.endsWith('/run'));
  const before = async () => {
    assert.deepEqual(writes(), []);
    assert.equal((await api.list({})).items.length, 0);
    assert.equal(content(root, 'title.txt'), 'Old');
    assert.equal(content(service, 'record.json'), '{}');
    assert.equal(hits, 0);
  };
  const button = (name) => page.getByRole('button', { name, exact: true });
  async function scope(name) {
    const dialog = page.getByRole('dialog', { name, exact: true });
    await dialog.waitFor();
    const card = dialog.locator('.linked-scope');
    assert.equal(await card.count(), 1);
    for (const project of [{ id: '', root }, ...links]) {
      const row = card.locator('[data-linked-root="' + project.id + '"]');
      assert(await row.isVisible());
      assert.equal(await row.locator('.linked-directory').textContent(), project.root);
      assert.equal(
        await row.locator('strong').textContent(),
        project.id ? '关联工程 @' + project.id : '主工程',
      );
      assert.deepEqual(
        await row.locator('li code').allTextContents(),
        project.id === ''
          ? ['title.txt', 'output.json']
          : project.id === 'api'
            ? ['@api/record.json']
            : [],
      );
    }
    assert.equal(await card.locator('.linked-read').innerText(), '仅核对，不允许改动');
    assert.deepEqual(await card.locator('[data-linked-root=""] li .caption').allTextContents(), [
      '编辑',
      '构建',
    ]);
    assert(
      await dialog.evaluate(
        (d) =>
          document.documentElement.scrollWidth <= innerWidth && d.scrollWidth <= d.clientWidth + 1,
      ),
    );
    if (process.env.CLINX_SCREENSHOTS)
      await page.screenshot({
        path: join(process.env.CLINX_SCREENSHOTS, 'linked-' + name + '.png'),
      });
  }
  return { page, button, api, root, service, reference, content, before, scope, writes };
}

// A self-consistent digest must not permit redirecting a project alias
// or adding a writable file to a project authorized for inspection only.
async function substitute(route, first) {
  const response = await route.fetch();
  const binding = await response.json();
  const { digest: _, ...basis } = binding.preview;
  for (const owner of [basis.plan, basis.prompt]) {
    if (first) owner.links[0].root += '/other';
    else owner.writable.push('@guide/template.json');
  }
  if (first) {
    const { updatedAt, windowOpened, ...initial } = basis.work;
    basis.work = initial;
    basis.first = { request: binding.request, openRequest: binding.openRequest };
  }
  binding.approval = binding.preview.digest = digest(basis);
  await route.fulfill({ response, json: binding });
}

test(
  'linked project scope remains bound across first approval, cancellation, delivery and another review at 390px',
  {
    timeout: 90000,
    skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE to check linked plans',
  },
  async (t) => {
    const { page, button, api, root, service, reference, content, before, scope, writes } =
      await fixture(t);
    const request = '把记录标题改成 Spring，保留已有标记。';
    const goal = page.getByLabel('你希望用户能做什么？');
    await goal.fill(request);
    const first = button('核对本机交付');
    const approve = button('保存并授权本次交付');
    await page.route('**/api/delivery/preview-new', (r) => substitute(r, true), { times: 1 });
    await first.click();
    await page.getByText(/本次授权与工程、目标或预览不一致/).waitFor();
    assert.equal(await approve.count(), 0);
    await before();
    await first.click();
    await scope('核对首次交付');
    await button('取消').click();
    assert.equal(await goal.inputValue(), request);
    await before();
    await first.click();
    await scope('核对首次交付');
    const status = '**/api/delivery/status?*';
    await page.route(status, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json.delivery?.links) json.delivery.links[0].root += '/other';
      await route.fulfill({ response, json });
    });
    await approve.click();
    await page.getByText(/交付回执中的工程与本次授权不一致/).waitFor();
    assert.equal(await page.locator('[data-delivery-reason="REVIEW"]').count(), 0);
    assert.deepEqual(writes(), ['/api/delivery/begin']);
    await page.unroute(status);
    await button('查询原交付').click();
    await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
    assert.deepEqual(writes(), ['/api/delivery/begin']);
    assert.equal(content(root, 'title.txt'), 'Spring');
    assert.equal(content(service, 'record.json'), '{"title":"Spring","kept":true}');
    assert.equal(content(reference, 'template.json'), '{"title":"Spring","kept":true}');
    assert.equal((await api.list({})).items.length, 1);
    await page.getByText('需要再改一版？', { exact: true }).waitFor();
    await page.getByText('交付步骤与原始记录', { exact: true }).click();
    const trace = page.locator('.local-delivery .linked-directories:visible');
    assert((await trace.first().innerText()).includes(reference));
    await page.getByText('需要再改一版？', { exact: true }).click();
    const repeat = button('再次核对本机交付');
    await page.route('**/api/delivery/preview', (r) => substitute(r, false), { times: 1 });
    await repeat.click();
    await page.getByText(/本次授权与工程、目标或预览不一致/).waitFor();
    assert.equal(await button('授权本次交付').count(), 0);
    await repeat.click();
    await scope('核对本机交付');
    await button('取消').click();
    assert.deepEqual(writes(), ['/api/delivery/begin']);
  },
);
