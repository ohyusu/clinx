import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { personal, temp } from './helpers.mjs';

const executablePath = process.env.CLINX_BROWSER_EXECUTABLE;
const live = {
  timeout: 90000,
  skip: executablePath ? false : 'Set CLINX_BROWSER_EXECUTABLE to check live site setup',
};
const goal = '把首页标题改成 Spring，保留页脚 Stable。';
const original =
  '<!doctype html><meta charset="utf-8"><header>Calendar</header><h1>Old</h1><footer>Stable</footer><script src="/ui.js"></script>';
const editor = `import {readFileSync,writeFileSync} from 'node:fs';
let input='';for await (const part of process.stdin) input+=part;
const {goal,writable}=JSON.parse(input);
if(writable.length!==1||writable[0]!=='public/index.html')throw Error('Wrong write scope');
const value=goal.checks.find(c=>c.id==='web-result').expect;
if(value!=='Spring')throw Error('Wrong objective');
const path=writable[0];
writeFileSync(path,readFileSync(path,'utf8').replace('>Old<','>Spring<')+'<!-- ran -->');`;

async function setup(t, width, save, { html = original, program = editor, request = goal } = {}) {
  const { database, dir, api } = await personal(t);
  const base = realpathSync(temp(t));
  const roots = ['one', 'two'].map((p) => join(base, p, 'app'));
  const profile = join(base, 'profile.json');
  // Both names and the original document match. Only the loaded script disambiguates them.
  for (const [id, root] of roots.entries()) {
    mkdirSync(join(root, 'public'), { recursive: true });
    writeFileSync(join(root, 'public/index.html'), html);
    writeFileSync(join(root, 'public/ui.js'), 'document.body.dataset.version="' + id + '";');
    writeFileSync(join(root, 'edit.mjs'), program);
    writeFileSync(join(root, 'package.json'), '{}');
  }
  const hits = [];
  const pageText = (index) => readFileSync(join(roots[index], 'public/index.html'), 'utf8');
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/')
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end(pageText(1));
    if (req.url === '/ui.js')
      return res
        .writeHead(200, { 'Content-Type': 'text/javascript' })
        .end(readFileSync(join(roots[1], 'public/ui.js')));
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = 'http://127.0.0.1:' + server.address().port + '/';
  const errors = [],
    posts = [];
  let browser, workspace;
  t.after(async () => {
    await browser?.close();
    await workspace?.close();
    server.closeAllConnections();
    server.close();
    assert.deepEqual(errors, []);
  });
  workspace = await serve({
    db: database,
    project: 'local',
    team: false,
    roots,
    personal: { state: dir },
    site: {
      site,
      browser: executablePath,
      host: 'command',
      executable: process.execPath,
      editor: 'edit.mjs',
      ...(save ? { save: profile } : {}),
    },
  });
  browser = await chromium.launch({ executablePath });
  const page = await browser.newPage({ viewport: { width, height: 880 } });
  page.setDefaultTimeout(20000);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('request', (r) => {
    if (r.method() === 'POST') posts.push([new URL(r.url()).pathname, r.postDataJSON()]);
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  const input = page.getByLabel('你希望用户能做什么？');
  await page.goto(workspace.url);
  await button('核对站点来源').waitFor();
  assert(!(await button('核对本机交付').isVisible()));
  await input.fill(request);
  assert.deepEqual(hits, []);
  assert.deepEqual(posts, []);
  assert.equal((await api.list({})).items.length, 0);
  assert(!existsSync(profile));
  return { browser, page, api, input, button, profile, site, roots, pageText, hits, posts };
}
async function shot(page, name) {
  assert(
    await page.evaluate(() => {
      const d = document.querySelector('dialog[open]');
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        (!d || d.scrollWidth <= d.clientWidth + 1)
      );
    }),
  );
  if (process.env.CLINX_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, name + '.png') });
}

for (const width of [360, 1280])
  test(
    'first site connection resolves the loaded copy and keeps approval separate at ' + width + 'px',
    live,
    async (t) => {
      const save = width === 360;
      const { page, browser, input, button, posts, api, hits, site, profile, pageText, roots } =
        await setup(t, width, save);
      const connect = button('确认接入');
      const dialog = page.getByRole('dialog', { name: '核对站点与检查' });
      const read = button('核对站点来源');
      await read.click();
      await connect.waitFor();
      assert(
        await dialog.evaluate(
          (d) => d.scrollTop === 0 && document.activeElement === d.querySelector('h2'),
        ),
      );
      assert.equal(await dialog.locator('.site-steps').count(), 0);
      assert((await dialog.innerText()).includes(roots[1]));
      assert(!(await dialog.innerText()).includes(roots[0]));
      assert.equal(await page.getByRole('combobox', { name: '要改的位置' }).inputValue(), '1');
      assert.equal(await page.getByRole('combobox', { name: '要保留的位置' }).inputValue(), '2');
      assert.equal(await page.getByLabel('预期文字').inputValue(), 'Spring');
      assert(await page.getByLabel('以后按目标调整此位置的文字').isChecked());
      assert(await page.getByLabel('public/index.html').isChecked());
      assert(!(await page.getByLabel('public/ui.js').isChecked()));
      await shot(page, 'site-binding-' + width);
      await dialog.getByText(/浏览器加载的 2 个文件/).click();
      assert((await dialog.innerText()).includes('/ui.js'));
      assert((await dialog.innerText()).includes('SHA-256'));
      await page.getByLabel('预期文字').press('Enter');
      await button('取消').click();
      assert.equal(await input.inputValue(), goal);
      assert.deepEqual(
        posts.map(([p]) => p),
        ['/api/site/observe'],
      );
      assert(!existsSync(profile));
      assert.equal(pageText(1), original);
      const count = hits.length;
      assert(count > 0);
      await read.click();
      await connect.click();
      const approve = button('保存并授权本次交付');
      await approve.waitFor();
      assert(hits.length > count);
      assert.equal(existsSync(profile), save);
      assert.equal(pageText(1), original);
      assert.equal((await api.list({})).items.length, 0);
      assert.deepEqual(
        posts.map(([p]) => p),
        [
          '/api/site/observe',
          '/api/site/observe',
          '/api/site/connect',
          '/api/delivery/preview-new',
        ],
      );
      const { ticket, ...body } = posts[2][1];
      assert(ticket);
      assert.deepEqual(body, {
        result: 1,
        guard: 2,
        expect: 'Spring',
        taskLabel: '首页标题',
        writable: ['public/index.html'],
      });
      assert.equal(posts[3][1].goal, goal);
      const plan = page.getByRole('dialog', { name: '核对首次交付' });
      assert((await plan.innerText()).includes(roots[1]));
      assert((await plan.innerText()).includes('Spring'));
      if (save) {
        const saved = JSON.parse(readFileSync(profile, 'utf8'));
        assert.equal(saved.plan.root, roots[1]);
        assert.equal(saved.requireMatchingSite, true);
        assert.deepEqual(
          saved.plan.probes[0].bindings.map((b) => b.path),
          ['/', '/ui.js'],
        );
      }
      await shot(page, 'site-approval-' + width);
      await approve.click();
      const done = page.locator('[data-delivery-reason="REVIEW"]');
      await done.waitFor();
      const permit = posts.find(([p]) => p.endsWith('/begin'))[1];
      assert.equal(pageText(1), original.replace('>Old<', '>Spring<') + '<!-- ran -->');
      assert.equal(pageText(0), original);
      const consumer = await browser.newPage();
      await consumer.goto(site);
      assert.equal(await consumer.locator('h1').innerText(), 'Spring');
      assert.equal(await consumer.locator('footer').innerText(), 'Stable');
      assert.equal(await consumer.locator('body').getAttribute('data-version'), '1');
      await consumer.close();
      await page.reload();
      await done.waitFor();
      assert.equal(posts.filter(([p]) => p.endsWith('/begin') || p.endsWith('/run')).length, 1);
      assert.equal(posts.filter(([p]) => p.endsWith('/connect')).length, 1);
      assert.equal((await api.list({})).items.length, 1);
      const result = await api.result(permit.work);
      assert.equal(result.work.goal.detail, goal);
      assert.equal(result.accepted, false);
      assert.equal(result.ready, false);
      const automated = result.cells.filter((c) => c.criterion.method === 'automated');
      assert.equal(automated.length, 2);
      assert(
        automated.every((c) => c.state === 'pass' && c.facts.some((f) => f.loaded.length === 2)),
      );
      assert.equal(pageText(1), original.replace('>Old<', '>Spring<') + '<!-- ran -->');
    },
  );

test(
  'a lost site connection reply leaves the approval unavailable until the original binding is read',
  live,
  async (t) => {
    const { page, button, posts, api, profile, pageText } = await setup(t, 390, true);
    let committed;
    await page.route('**/api/site/connect', async (route) => {
      const response = await route.fetch();
      committed = await response.json();
      await route.abort('connectionreset');
    });
    await button('核对站点来源').click();
    await button('确认接入').click();
    await page.getByText(/接入状态尚未确认/).waitFor();
    assert.equal(committed?.connected, true);
    assert.equal(committed?.ticket, posts.find(([p]) => p.endsWith('/connect'))[1].ticket);
    assert(await button('确认接入').isDisabled());
    assert.equal(await page.getByLabel('预期文字').inputValue(), 'Spring');
    assert.equal(await button('保存并授权本次交付').count(), 0);
    const stored = readFileSync(profile);
    await page.reload();
    await button('核对本机交付').waitFor();
    assert.equal(await button('核对站点来源').count(), 0);
    assert.deepEqual(
      posts.map(([p]) => p),
      ['/api/site/observe', '/api/site/connect'],
    );
    assert.deepEqual(readFileSync(profile), stored);
    assert.equal((await api.list({})).items.length, 0);
    assert.equal(pageText(1), original);
  },
);

test(
  'site review displays line breaks but verifies the exact selected section on the edited page',
  live,
  async (t) => {
    const html = original.replace(
      '<h1>Old</h1><footer>Stable</footer>',
      '<h1>Old<br>Title</h1><section id="south"><h2>South<br>Gate</h2></section><section id="north"><h2>North<br>Gate</h2></section>',
    );
    const { page, browser, site, button, posts, api, profile, pageText } = await setup(
      t,
      390,
      true,
      {
        html,
        program: editor.replace('>Old<', '>Old<br>Title<'),
        request: '把首页标题改成 Spring。',
      },
    );
    await button('核对站点来源').click();
    const dialog = page.getByRole('dialog', { name: '核对站点与检查' });
    await dialog.getByText(/↵ 表示页面文字中的换行/).waitFor();
    const target = dialog.getByRole('combobox', { name: '要改的位置' });
    const protection = dialog.getByRole('combobox', { name: '要保留的位置' });
    assert.equal(await target.locator('option:checked').textContent(), 'h1 · Old ↵ Title');
    await dialog.getByText(/当前显示「Old ↵ Title」/).waitFor();
    assert.equal(await protection.inputValue(), '');
    await button('确认接入').click();
    assert(!posts.some(([path]) => path.endsWith('/connect')));
    assert(
      (await protection.locator('option').allTextContents()).includes(
        'section#south h2 · South ↵ Gate',
      ),
    );
    await protection.selectOption({ label: 'section#north h2 · North ↵ Gate' });
    await dialog.getByText(/保持 section#north h2 的「North ↵ Gate」不变/).waitFor();
    assert.equal(
      await protection.locator('option:checked').textContent(),
      'section#north h2 · North ↵ Gate',
    );
    await shot(page, 'site-lines-390');
    await button('确认接入').click();
    const approve = button('保存并授权本次交付');
    await approve.waitFor();
    const saved = JSON.parse(readFileSync(profile, 'utf8'));
    const guard = saved.plan.probes[0].tests.find((c) => c.check === 'web-guard');
    assert.deepEqual(guard.assertions, [{ selector: 'section#north h2', values: ['North\nGate'] }]);
    assert.equal(saved.checks.find((c) => c.id === 'web-guard').expect, 'North\nGate');
    assert.equal(pageText(1), html);
    await approve.click();
    await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
    const consumer = await browser.newPage();
    await consumer.goto(site);
    assert.equal(await consumer.locator('h1').innerText(), 'Spring');
    assert.equal(await consumer.locator('section#south h2').innerText(), 'South\nGate');
    assert.equal(await consumer.locator('section#north h2').innerText(), 'North\nGate');
    await consumer.close();
    assert.equal(pageText(0), html);
    const permit = posts.find(([path]) => path.endsWith('/begin'))[1];
    const result = await api.result(permit.work);
    for (const id of ['web-result', 'web-guard'])
      assert.equal(result.cells.find((c) => c.check === id).state, 'pass');
    assert.equal(result.accepted, false);
  },
);

const withActions = original.replace(
  '<footer>',
  `
<button type="button" id="view">查看详情</button>
<button type="button" id="more">下一页</button>
<h3 id="answer">尚未展开</h3>
<div id="summary"><b>待定</b> <b>未开始</b></div>
<script>
const title=document.getElementById('answer');
const rows=document.querySelectorAll('#summary b');
document.getElementById('view').onclick=()=>{
  title.textContent='明日安排';
  rows[0].textContent='上午';rows[1].textContent='看展';
};
document.getElementById('more').onclick=()=>{
  if(title.textContent==='明日安排'){
    title.textContent='后天安排';
    rows[0].textContent='下午';rows[1].textContent='散步';
  }
};
</script><footer>`,
);

async function actionsReview(page, button) {
  await button('核对站点来源').click();
  const panel = page.locator('details.site-steps');
  if (!(await panel.evaluate((n) => n.open))) await panel.locator(':scope > summary').click();
  const picker = page.getByRole('combobox', { name: '要试按的按钮', exact: true });
  const result = (s) =>
    page.locator('[data-site-result]').filter({ hasText: s }).getByRole('checkbox');
  const press = async (name) => {
    await picker.selectOption({ label: name });
    await button('试按此按钮').click();
  };
  return { picker, result, press };
}

test(
  'a recorded button path groups results, permits updates and replays in a fresh browser',
  live,
  async (t) => {
    const { page, button, posts, api, profile, site, browser, pageText } = await setup(
      t,
      360,
      true,
      { html: withActions },
    );
    const { picker, result, press } = await actionsReview(page, button);
    assert.equal(await picker.inputValue(), '');
    await button('试按此按钮').click();
    assert.equal(posts.length, 1);
    await press('查看详情');
    await result('明日安排').check();
    await button('确认接入').click();
    await page.getByText(/还有未保存的结果/).waitFor();
    assert(!posts.some(([p]) => p.endsWith('/connect')));
    await button('加入验证').click();
    await button('重新开始').click();
    await press('查看详情');
    await button('更新验证').waitFor();
    assert(await result('明日安排').isChecked());
    await result('看展').check();
    await shot(page, 'site-path-360');
    await button('更新验证').click();
    await page.getByText(/路径 1.*查看详情.*2 项/).waitFor();
    assert.equal(await button('移除路径 2').count(), 0);
    await press('下一页');
    await result('后天安排').check();
    await button('加入验证').click();
    await button('移除路径 2').waitFor();
    await button('重新开始').click();
    await press('下一页');
    await page.getByText(/未观察到可核对的文字变化/).waitFor();
    await result('尚未展开').check();
    await button('加入验证').click();
    await button('移除路径 3').click();
    assert.equal(await button('移除路径 3').count(), 0);
    assert(!existsSync(profile));
    assert.equal(pageText(1), withActions);
    await button('确认接入').click();
    const approve = button('保存并授权本次交付');
    await approve.waitFor();
    assert.equal((await api.list({})).items.length, 0);
    const review = page
      .getByRole('dialog', { name: '核对首次交付' })
      .locator('.button-review:visible');
    await review.waitFor();
    const rows = review.locator('li');
    assert.equal(await rows.count(), 2);
    assert((await rows.first().innerText()).includes('「查看详情」'));
    assert((await rows.first().innerText()).includes('「上午」、「看展」'));
    assert((await rows.nth(1).innerText()).includes('「查看详情」 → 「下一页」'));
    assert((await rows.nth(1).innerText()).includes('后天安排'));
    assert((await rows.first().innerText()).includes(site));
    await review.scrollIntoViewIfNeeded();
    await shot(page, 'site-button-approval-360');
    const steps = posts.filter(([p]) => p.endsWith('/step')).map(([, b]) => b);
    assert.deepEqual(
      steps.map((s) => s.button),
      [0, 0, 1, 1],
    );
    assert.equal(new Set(steps.map((s) => s.request)).size, 4);
    const { routes } = posts.find(([p]) => p.endsWith('/connect'))[1];
    assert.equal(routes.length, 2);
    assert.equal(routes[0].path, steps[2].path);
    assert.equal(routes[0].results.length, 2);
    assert.equal(routes[1].results.length, 1);
    assert(!steps[3].path);
    const saved = JSON.parse(readFileSync(profile, 'utf8'));
    const [first, second] = saved.plan.probes[0].tests.slice(2);
    assert.equal(first.check, 'web-path-1');
    assert.deepEqual(
      first.assertions.map((r) => r.values),
      [['明日安排'], ['上午', '看展']],
    );
    assert.deepEqual(
      second.steps.map((s) => s.name),
      ['查看详情', '下一页'],
    );
    assert.equal(pageText(1), withActions);
    await approve.click();
    await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
    const permit = posts.find(([p]) => p.endsWith('/begin'))[1];
    const work = await api.result(permit.work);
    for (const id of ['web-result', 'web-guard', 'web-path-1', 'web-path-2'])
      assert.equal(work.cells.find((c) => c.check === id).state, 'pass');
    assert.equal(work.accepted, false);
    const beforeFeedback = posts.length;
    await page
      .locator('section.entry')
      .filter({ has: page.locator('p.sub').filter({ hasText: /^web-path-1 ·/ }) })
      .getByRole('button', { name: '反馈问题' })
      .click();
    const feedback = page.getByRole('dialog', { name: '反馈这一版的问题' });
    await feedback.getByLabel('补充复现步骤与前后状态').check();
    const useSteps = button('带入已核对的按钮步骤');
    const stepsField = feedback.getByLabel('复现步骤，每行一步');
    assert.equal(await stepsField.inputValue(), '');
    await useSteps.click();
    assert(await useSteps.isDisabled());
    assert.equal(await stepsField.inputValue(), '点击「查看详情」');
    assert.equal(await feedback.getByLabel('操作前的状态').inputValue(), '');
    assert.equal(await feedback.getByLabel('操作后的实际结果').inputValue(), '');
    const handwritten = '打开首页\n点击「查看详情」';
    await stepsField.fill(handwritten);
    assert(await useSteps.isDisabled());
    await feedback.getByLabel('补充复现步骤与前后状态').uncheck();
    await feedback.getByLabel('补充复现步骤与前后状态').check();
    assert.equal(await stepsField.inputValue(), handwritten);
    await stepsField.scrollIntoViewIfNeeded();
    await shot(page, 'site-button-feedback-360');
    await button('取消').click();
    assert.equal(posts.length, beforeFeedback);
    const consumer = await browser.newPage();
    await consumer.goto(site);
    assert.equal(await consumer.locator('h1').innerText(), 'Spring');
    await consumer.getByRole('button', { name: '查看详情' }).click();
    assert.deepEqual(await consumer.locator('#summary b').allInnerTexts(), ['上午', '看展']);
    await consumer.getByRole('button', { name: '下一页' }).click();
    assert.equal(await consumer.locator('#answer').innerText(), '后天安排');
    await consumer.close();
  },
);

test(
  'a lost trial result blocks submission and retries, and cancellation keeps the original goal',
  live,
  async (t) => {
    const { page, button, posts, api, profile, input, pageText } = await setup(t, 1280, true, {
      html: withActions,
    });
    let observed;
    await page.route('**/api/site/step', async (route) => {
      const response = await route.fetch();
      observed = await response.json();
      await route.abort('connectionreset');
    });
    const { press } = await actionsReview(page, button);
    await press('查看详情');
    await page.getByText(/不会自动重试/).waitFor();
    assert.deepEqual(observed.steps, ['查看详情']);
    assert(await button('试按此按钮').isDisabled());
    assert(await button('确认接入').isDisabled());
    await button('取消').click();
    assert.equal(await input.inputValue(), goal);
    assert.deepEqual(
      posts.map(([p]) => p),
      ['/api/site/observe', '/api/site/step'],
    );
    assert.equal((await api.list({})).items.length, 0);
    assert(!existsSync(profile));
    assert.equal(pageText(1), withActions);
  },
);

test('a successful title change still fails when a clicked result regresses', live, async (t) => {
  const { page, button, posts, api, pageText } = await setup(t, 1280, false, {
    html: withActions,
    program: editor.replace("+'<!-- ran -->'", ".replace('看展','看戏')+'<!-- ran -->'"),
  });
  const { press, result } = await actionsReview(page, button);
  await press('查看详情');
  await result('明日安排').check();
  await result('看展').check();
  await button('加入验证').click();
  await button('确认接入').click();
  await button('保存并授权本次交付').click();
  await page.locator('[data-delivery-reason="LIMIT"]').waitFor();
  const permit = posts.find(([p]) => p.endsWith('/begin'))[1];
  const work = await api.result(permit.work);
  assert.equal(work.cells.find((c) => c.check === 'web-result').state, 'pass');
  assert.equal(work.cells.find((c) => c.check === 'web-guard').state, 'pass');
  assert.equal(work.cells.find((c) => c.check === 'web-path-1').state, 'fail');
  assert.equal(work.accepted, false);
  assert.equal(work.ready, false);
  assert(pageText(1).includes('看戏'));
  assert.equal(posts.filter(([p]) => p.endsWith('/begin')).length, 1);
});

test(
  'a changed trial response requires explicit review, even if only unselected rows changed',
  live,
  async (t) => {
    const { page, button, posts, profile } = await setup(t, 360, true, { html: withActions });
    const { press, result } = await actionsReview(page, button);
    await press('查看详情');
    await result('明日安排').check();
    await button('加入验证').click();
    await button('重新开始').click();
    // Change the reported observation only, without modifying the bound directory.
    await page.route('**/api/site/step', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.results.find((r) => r.selector === 'div#summary b').values[1] = '读书';
      await route.fulfill({ response, json });
    });
    await press('查看详情');
    await page.getByText(/旧路径已失效/).waitFor();
    assert(await result('明日安排').isChecked());
    assert(await button('放弃本次选择').isDisabled());
    await button('确认接入').click();
    assert(!posts.some(([p]) => p.endsWith('/connect')));
    await button('移除路径 1').click();
    await button('重新开始').click();
    await button('取消').click();
    assert(!existsSync(profile));
  },
);

test(
  'a missing button explains an unconfirmed path without accepting the work',
  live,
  async (t) => {
    const { page, button, posts, api } = await setup(t, 390, true, {
      html: withActions,
      program: editor.replace("+'<!-- ran -->'", ".replace('>查看详情<','>其他<')+'<!-- ran -->'"),
    });
    const { press, result } = await actionsReview(page, button);
    await press('查看详情');
    await result('明日安排').check();
    await button('加入验证').click();
    await button('确认接入').click();
    await button('保存并授权本次交付').click();
    await page.locator('[data-delivery-reason="UNCONFIRMED"]').waitFor();
    await page
      .getByText(/按钮复验未能确认本版结果。.*按钮/)
      .first()
      .waitFor();
    const permit = posts.find(([p]) => p.endsWith('/begin'))[1];
    const work = await api.result(permit.work);
    assert.equal(work.cells.find((c) => c.check === 'web-result').state, 'pass');
    assert.equal(work.cells.find((c) => c.check === 'web-path-1').state, 'unknown');
    assert.equal(work.accepted, false);
    assert.equal(work.ready, false);
  },
);

for (const group of [false, true])
  test(
    'corrects a clicked ' + (group ? 'group member' : 'single value') + ' without a static change',
    live,
    async (t) => {
      const from = group ? '看展' : '明日安排';
      const to = group ? '看戏' : '本周安排';
      const program = editor
        .replace("c.id==='web-result'", "c.id==='web-path-1'")
        .replace("value!=='Spring'", "!value.includes('" + to + "')")
        .replace("'>Old<','>Spring<'", "'" + from + "','" + to + "'");
      const { page, button, posts, api, profile, browser, site, pageText } = await setup(
        t,
        390,
        true,
        {
          html: withActions,
          program,
          request: '点击查看详情后，应该看到' + to + '。',
        },
      );
      const { press, result } = await actionsReview(page, button);
      const keep = page.getByRole('combobox', { name: '要保留的位置' });
      const guard = (await keep.locator('option').allTextContents()).find((s) =>
        s.includes('尚未展开'),
      );
      await keep.selectOption({ label: guard });
      const expected = page.getByLabel('预期文字');
      await expected.fill('静态目标草稿');
      await press('查看详情');
      const fix = (text) =>
        page
          .locator('[data-site-result]')
          .filter({ hasText: text })
          .getByRole('button', { name: '纠正这个结果' });
      const correct = page.getByLabel('正确文字', { exact: true });
      const index = page.getByRole('combobox', { name: '要纠正的值', exact: true });
      await fix(from).click();
      assert(await expected.isHidden());
      assert(await result(from).isChecked());
      assert(await result(from).isDisabled());
      if (group) {
        assert(await correct.isDisabled());
        await index.selectOption('1');
      }
      await correct.fill(from);
      await button('加入验证').click();
      assert(!posts.some(([p]) => p.endsWith('/connect')));
      assert.equal(await button('移除路径 1').count(), 0);
      await correct.fill(to);
      if (group) {
        await index.selectOption('0');
        assert.equal(await correct.inputValue(), '');
        await index.selectOption('1');
        assert.equal(await correct.inputValue(), to);
        await fix('明日安排').click();
        assert(!(await result('看展').isChecked()));
        await fix('看展').click();
        await index.selectOption('1');
        assert.equal(await correct.inputValue(), to);
        await result('明日安排').check();
      } else {
        await button('取消纠正').click();
        assert.equal(await expected.inputValue(), '静态目标草稿');
        assert(!(await result(from).isChecked()));
        await fix(from).click();
        assert.equal(await correct.inputValue(), to);
      }
      await button('确认接入').click();
      assert(!posts.some(([p]) => p.endsWith('/connect')));
      await correct.scrollIntoViewIfNeeded();
      await shot(page, group ? 'site-correct-group' : 'site-correct-single');
      await button('加入验证').click();
      await button('更新验证').waitFor();
      const summary = page.locator('.site-fix-overview');
      assert((await summary.innerText()).includes(from));
      assert((await summary.innerText()).includes(to));
      if (group) await button('重新开始').click();
      assert(await expected.isHidden());
      await button('确认接入').click();
      const approve = button('保存并授权本次交付');
      await approve.waitFor();
      const req = posts.find(([p]) => p.endsWith('/connect'))[1];
      assert.deepEqual(Object.keys(req).sort(), [
        'correction',
        'guard',
        'routes',
        'ticket',
        'writable',
      ]);
      const i = group ? 1 : 0;
      assert.equal(req.routes.length, 1);
      assert.deepEqual(req.correction, {
        path: req.routes[0].path,
        result: req.routes[0].results[i],
        value: i,
        expect: to,
      });
      const stored = JSON.parse(readFileSync(profile, 'utf8'));
      assert.deepEqual(stored.correction, { route: 0, result: i, value: i, observed: from });
      assert.deepEqual(
        stored.checks.map((c) => [c.id, c.category]),
        [
          ['web-guard', 'protect'],
          ['web-path-1', 'required'],
        ],
      );
      const [base, change] = stored.plan.probes[0].tests;
      assert.deepEqual(base.assertions[0].values, ['尚未展开']);
      assert.deepEqual(
        change.assertions.map((a) => a.values),
        group ? [['明日安排'], ['上午', to]] : [[to]],
      );
      assert.equal(pageText(1), withActions);
      assert.equal((await api.list({})).items.length, 0);
      await approve.click();
      await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
      const work = await api.result(posts.find(([p]) => p.endsWith('/begin'))[1].work);
      assert.equal(work.cells.find((c) => c.check === 'web-path-1').state, 'pass');
      assert.equal(work.cells.find((c) => c.check === 'web-guard').state, 'pass');
      assert.equal(work.accepted, false);
      const consumer = await browser.newPage();
      await consumer.goto(site);
      assert.equal(await consumer.locator('#answer').innerText(), '尚未展开');
      assert.equal(await consumer.locator('h1').innerText(), 'Old');
      await consumer.getByRole('button', { name: '查看详情' }).click();
      assert.equal(await consumer.locator('#answer').innerText(), group ? '明日安排' : to);
      assert.deepEqual(await consumer.locator('#summary b').allInnerTexts(), [
        '上午',
        group ? to : '看展',
      ]);
      await consumer.close();
    },
  );

const detailBlock =
  '<details><summary>查看记录</summary><pre id="traceData">{"event":21,"name":"Train"}</pre></details>';
const detailsOnly = original.replace('<footer>', detailBlock + '<footer>');
const detailsAfterClick = detailsOnly.replace(
  '<footer>',
  `<button type="button" id="next">下一条</button>
<button type="button">上一条</button><button type="button">列表</button><h3>尚未选择</h3>
<script>
document.getElementById('next').onclick=()=>{
  document.querySelector('h3').textContent='已选择';
  document.getElementById('traceData').textContent='{"event":28,"copy":{"event":28},"name":"Train","active":true,"note":null}';
};
</script><footer>`,
);

test(
  'a quoted button and an explicit final disclosure keep text and typed record fields distinct',
  live,
  async (t) => {
    const program = editor
      .replace("c.id==='web-result'", "c.id==='web-path-2'")
      .replace("value!=='Spring'", "!value.includes('29')")
      .replace("'>Old<','>Spring<'", `'"event":28','"event":29'`);
    const { page, button, posts, api, profile, browser, site, pageText } = await setup(
      t,
      390,
      true,
      {
        html: detailsAfterClick,
        program,
        request: '点击「下一条」，再展开「查看记录」，事件编号应为 29。',
      },
    );
    const { result } = await actionsReview(page, button);
    const keep = page.getByRole('combobox', { name: '要保留的位置' });
    await keep.selectOption({ label: 'footer · Stable' });
    assert.equal(posts.length, 1);
    assert.equal(await button('试按「上一条」').count(), 0);
    await button('试按「下一条」').scrollIntoViewIfNeeded();
    await shot(page, 'site-quick-390');
    await button('试按「下一条」').click();
    await result('已选择').check();
    await button('加入验证').click();
    await button('移除路径 1').waitFor();
    const attempts = () => posts.filter(([p]) => p.endsWith('/step')).map(([, body]) => body);
    assert.equal(attempts().length, 1);
    await button('展开「查看记录」').click();
    const row = (key) => page.locator('[data-site-result][data-field="' + key + '"]');
    const select = (key) => row(key).getByRole('checkbox');
    const fix = (key) => row(key).getByRole('button', { name: '纠正这个结果' });
    await row('event').waitFor();
    assert.equal(await button('试按此按钮').count(), 0);
    assert.equal(await button('展开此详情').count(), 0);
    assert.equal(attempts().length, 2);
    assert.equal(attempts()[0].button, 0);
    assert(!('disclosure' in attempts()[0]));
    assert.equal(attempts()[1].disclosure, 0);
    assert(!('button' in attempts()[1]));
    assert(attempts()[1].path);
    assert((await row('event').innerText()).includes('整数'));
    assert((await row('copy.event').innerText()).includes('28'));
    assert.equal(await fix('note').count(), 0);
    await fix('active').click();
    const correct = page.getByLabel('正确文字', { exact: true });
    await correct.fill('False');
    await button('加入验证').click();
    assert.equal(await button('移除路径 2').count(), 0);
    await fix('event').click();
    for (const invalid of ['28', '01', '+1', '-0', '1.5', '1e2', '1000']) {
      await correct.fill(invalid);
      await button('加入验证').click();
      assert.equal(await button('移除路径 2').count(), 0);
    }
    await correct.fill('29');
    for (const field of ['name', 'active', 'note']) await select(field).check();
    await button('加入验证').click();
    await button('移除路径 2').waitFor();
    assert(await select('event').isChecked());
    assert(!(await select('copy.event').isChecked()));
    await select('copy.event').check();
    await button('更新验证').click();
    await correct.scrollIntoViewIfNeeded();
    await shot(page, 'site-field-390');
    await button('确认接入').click();
    const approve = button('保存并授权本次交付');
    await approve.waitFor();
    const request = posts.find(([p]) => p.endsWith('/connect'))[1];
    const review = page.locator('.button-review:visible');
    assert((await review.innerText()).includes('「下一条」 → 展开「查看记录」'));
    assert((await review.innerText()).includes('event [number]　「29」'));
    assert((await review.innerText()).includes('copy.event [number]　「28」'));
    assert.equal(request.routes.length, 2);
    assert.equal(request.routes[0].path, attempts()[1].path);
    assert.equal(request.routes[1].path, request.correction.path);
    assert.equal(request.correction.expect, '29');
    const saved = JSON.parse(readFileSync(profile, 'utf8'));
    assert.equal(saved.correction.route, 1);
    const test = saved.plan.probes[0].tests[2];
    assert.deepEqual(test.steps, [
      { action: 'button', name: '下一条' },
      { action: 'expand', name: '查看记录' },
    ]);
    const fields = Object.fromEntries(
      test.assertions.map((a) => [a.field.join('.'), [a.valueType, ...a.values]]),
    );
    assert.deepEqual(fields, {
      event: ['number', '29'],
      'copy.event': ['number', '28'],
      name: ['string', 'Train'],
      active: ['boolean', 'true'],
      note: ['null', 'null'],
    });
    assert.equal(pageText(1), detailsAfterClick);
    await approve.click();
    await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
    const work = await api.result(posts.find(([p]) => p.endsWith('/begin'))[1].work);
    for (const check of ['web-guard', 'web-path-1', 'web-path-2'])
      assert.equal(work.cells.find((c) => c.check === check).state, 'pass');
    assert.equal(work.accepted, false);
    const sent = posts.length;
    await page
      .locator('section.entry')
      .filter({ has: page.locator('p.sub').filter({ hasText: /^web-path-2 ·/ }) })
      .getByRole('button', { name: '反馈问题' })
      .click();
    const feedback = page.getByRole('dialog', { name: '反馈这一版的问题' });
    await feedback.getByLabel('补充复现步骤与前后状态').check();
    await button('带入已核对的详情步骤').click();
    assert.equal(
      await feedback.getByLabel('复现步骤，每行一步').inputValue(),
      '点击「下一条」\n展开「查看记录」',
    );
    assert.equal(await feedback.getByLabel('操作前的状态').inputValue(), '');
    assert.equal(await feedback.getByLabel('操作后的实际结果').inputValue(), '');
    await button('取消').click();
    assert.equal(posts.length, sent);
    const consumer = await browser.newPage();
    await consumer.goto(site);
    await consumer.getByRole('button', { name: '下一条' }).click();
    await consumer.locator('summary').click();
    assert.deepEqual(JSON.parse(await consumer.locator('#traceData').innerText()), {
      event: 29,
      copy: { event: 28 },
      name: 'Train',
      active: true,
      note: null,
    });
    await consumer.close();
  },
);

test(
  'the homepage disclosure picker never opens by itself and protects a typed value',
  live,
  async (t) => {
    const { page, button, posts, profile, api } = await setup(t, 390, true, { html: detailsOnly });
    await actionsReview(page, button);
    assert.equal(await button('试按此按钮').count(), 0);
    await page
      .getByRole('combobox', { name: '要展开的详情', exact: true })
      .selectOption({ label: '查看记录' });
    assert.equal(posts.length, 1);
    await button('展开此详情').click();
    await page.locator('[data-field="event"]').getByRole('checkbox').check();
    await button('加入验证').click();
    await button('确认接入').click();
    const approve = button('保存并授权本次交付');
    await approve.waitFor();
    const expand = posts.filter(([p]) => p.endsWith('/step'));
    assert.equal(expand.length, 1);
    assert.deepEqual(Object.keys(expand[0][1]).sort(), ['disclosure', 'request', 'ticket']);
    const saved = JSON.parse(readFileSync(profile, 'utf8'));
    const test = saved.plan.probes[0].tests.at(-1);
    assert.deepEqual(test.steps, [{ action: 'expand', name: '查看记录' }]);
    assert.deepEqual(test.assertions, [
      { selector: 'pre#traceData', field: ['event'], valueType: 'number', values: ['21'] },
    ]);
    await approve.click();
    await page.locator('[data-delivery-reason="REVIEW"]').waitFor();
    const work = await api.result(posts.find(([p]) => p.endsWith('/begin'))[1].work);
    for (const check of ['web-result', 'web-guard', 'web-path-1'])
      assert.equal(work.cells.find((c) => c.check === check).state, 'pass');
  },
);

test(
  'changing the field address in a receipt blocks approval even if selector, type and value match',
  live,
  async (t) => {
    const { page, button, posts, api } = await setup(t, 390, false, {
      html: detailsOnly.replace('"event":21', '"event":21,"copy":{"event":21}'),
    });
    await actionsReview(page, button);
    await button('展开「查看记录」').click();
    await page.locator('[data-field="event"]').getByRole('checkbox').check();
    await button('加入验证').click();
    assert(!(await page.locator('[data-field="copy.event"]').getByRole('checkbox').isChecked()));
    await page.route('**/api/site/connect', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      json.delivery.sitePaths[0].results[0].field = ['copy', 'event'];
      await route.fulfill({ response, json });
    });
    await button('确认接入').click();
    await page.getByText(/接入状态尚未确认/).waitFor();
    assert(await button('确认接入').isDisabled());
    assert(!posts.some(([p]) => p.includes('/delivery/')));
    assert.equal((await api.list({})).items.length, 0);
  },
);

test(
  'named shortcuts offer a passive choice and two action paths need no unrelated landing label',
  live,
  async (t) => {
    const { page, button, posts, profile, api } = await setup(t, 390, true, {
      html: detailsAfterClick,
      request: '点击「下一条」，展开查看记录时显示了别次的编号，请恢复对应的事件。',
    });
    await button('核对站点来源').click();
    const panel = page.locator('details.site-steps');
    assert(await panel.evaluate((n) => n.open));
    assert.deepEqual(
      posts.map(([p]) => p),
      ['/api/site/observe'],
    );
    const guard = page.getByRole('combobox', { name: '要保留的位置' });
    assert.equal(await guard.inputValue(), '');
    await button('试按「下一条」').click();
    await page
      .locator('[data-site-result]')
      .filter({ hasText: '已选择' })
      .getByRole('checkbox')
      .check();
    await button('加入验证').click();
    await button('展开「查看记录」').click();
    const entry = page.locator('[data-field="event"]');
    await entry.getByRole('button', { name: '纠正这个结果' }).click();
    await page.getByLabel('正确文字', { exact: true }).fill('29');
    await button('加入验证').click();
    await page.getByText(/已用另一条操作保护原结果/).waitFor();
    assert.equal(await guard.inputValue(), '');
    assert(!(await guard.evaluate((n) => n.required)));
    await button('确认接入').click();
    await button('保存并授权本次交付').waitFor();
    const request = posts.find(([p]) => p.endsWith('/connect'))[1];
    assert(!('guard' in request));
    const saved = JSON.parse(readFileSync(profile, 'utf8'));
    assert.deepEqual(
      saved.checks.map((c) => [c.id, c.category]),
      [
        ['web-path-1', 'protect'],
        ['web-path-2', 'required'],
      ],
    );
    assert.equal((await api.list({})).items.length, 0);
    assert(!posts.some(([p]) => p.endsWith('/begin')));
  },
);

test('an explicit guard survives switching to a corrected action', live, async (t) => {
  const { page, button, posts } = await setup(t, 390, true, { html: withActions, request: goal });
  const { press } = await actionsReview(page, button);
  await press('查看详情');
  await page
    .locator('[data-site-result]')
    .filter({ hasText: '明日安排' })
    .getByRole('button', { name: '纠正这个结果' })
    .click();
  await page.getByLabel('正确文字', { exact: true }).fill('春日安排');
  await button('加入验证').click();
  await button('移除路径 1').waitFor();
  const keep = page.getByRole('combobox', { name: '要保留的位置' });
  await keep.selectOption({ label: 'h1 · Old' });
  await button('确认接入').click();
  await page.getByText('请选择要保留的「Stable」所在的位置。').waitFor();
  assert(!posts.some(([p]) => p.endsWith('/connect')));
  assert(await keep.evaluate((input) => document.activeElement === input));
});
