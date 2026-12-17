import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { serve } from '../dist/server.js';
import { snapshot } from '../dist/operations/snapshot.js';
import { inspectSnapshot } from '../dist/operations/health.js';
import { render } from '../dist/output.js';
import {
  personal,
  content,
  open,
  deliver,
  request,
  target,
  record,
  observe,
  opinion,
  goal,
} from './helpers.mjs';

test('moving, withdrawing and replacing a preview preserves the original delivery and invalidates the decision', async (t) => {
  const { api, dir } = await personal(t);
  const first = { ...content(), preview: 'https://example.org/one' };
  let r = await deliver(api, await open(api), first);
  r = await record(
    api,
    r,
    ['query', 'page'].map((k) => observe(first, k)),
  );
  const before = await api.result('w');
  r = await api.apply(
    request('review', {
      ...target(r),
      evidence: before.evidence,
      opinions: ['query', 'page'].map((k) => opinion(k)),
    }),
  );
  assert.equal((await api.result('w')).accepted, true);
  const restart = (preview) =>
    request('restart', { ...target(r), reason: 'Rotated the preview endpoint', preview });
  for (const address of [
    'file:///tmp/app',
    'https://example.org/test?query',
    'http://example.org/plain',
    'https://example.org/x#fragment',
  ])
    await assert.rejects(api.apply(restart(address)));
  const url = 'https://example.org/two';
  const renewal = restart(url);
  const stale = restart(null);
  r = await api.apply(renewal);
  assert.deepEqual(await api.apply(renewal), r);
  await assert.rejects(api.apply(stale), { code: 'STALE' });
  const updated = await api.result('w');
  assert.deepEqual(updated.content, first);
  assert.equal(updated.work.candidate, before.work.candidate);
  assert.equal(updated.work.window, 2);
  assert.deepEqual(updated.work.previewUpdate, { url, by: 'self', event: r.seq });
  assert.equal(updated.passing, 0);
  assert(!updated.accepted);
  assert(render(updated, false).includes(url));
  assert(!render(updated, false).includes(first.preview));
  inspectSnapshot(await snapshot({ state: dir }));
  r = await api.apply(request('restart', { ...target(r), reason: 'Retry' }));
  assert.deepEqual((await api.result('w')).work.previewUpdate, updated.work.previewUpdate);
  r = await api.apply(restart(null));
  const removed = await api.result('w');
  assert.equal(removed.work.previewUpdate.url, null);
  assert(!render(removed, false).includes('https:'));
  assert.deepEqual(removed.content, first);
  inspectSnapshot(await snapshot({ state: dir }));
  r = await deliver(api, r, content('next'));
  assert.equal((await api.result('w')).work.previewUpdate, undefined);
  r = await api.apply(restart(url));
  await api.apply(
    request('revise', {
      expected: r.seq,
      goal: { ...goal, title: 'New scope' },
      reason: 'New objective',
    }),
  );
  assert.equal((await api.result('w')).work.previewUpdate, undefined);
  inspectSnapshot(await snapshot({ state: dir }));
});

test(
  'an expired loopback preview can move on the same work page without fetching the new address until a click',
  { skip: !process.env.CLINX_BROWSER_EXECUTABLE },
  async (t) => {
    const { api, dir, database } = await personal(t);
    const requests = [];
    async function preview() {
      const server = createServer((req, res) => {
        if (req.url === '/page') requests.push(server.address().port);
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('City search');
      }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      const stop = async () => {
        if (server.listening) {
          const closed = once(server, 'close');
          server.close();
          server.closeAllConnections();
          await closed;
        }
      };
      t.after(stop);
      const port = server.address().port;
      return { stop, port, url: 'http://127.0.0.1:' + port + '/page' };
    }
    const old = await preview(),
      replacement = await preview();
    const a = await deliver(api, await open(api), { ...content(), preview: old.url });
    const work = await serve({
      db: database,
      project: 'local',
      team: false,
      roots: [],
      library: join(dir, 'skills'),
    });
    t.after(() => work.close());
    const browser = await chromium.launch({ executablePath: process.env.CLINX_BROWSER_EXECUTABLE });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 390, height: 810 } });
    page.setDefaultTimeout(5000);
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    const link = (name) => page.getByRole('link', { name, exact: true });
    await page.goto(work.url);
    await page.locator('[href="#work/w"]').click();
    const source = page.url();
    assert.equal(await link('打开声明的预览 ↗').getAttribute('href'), old.url);
    await old.stop();
    await page.getByText('工作信息与更多操作', { exact: true }).click();
    await click('重新准备预览');
    await page.getByLabel('新的预览地址').fill(replacement.url);
    await page.getByLabel('变更原因').fill('原预览服务已停止');
    await click('更新入口并重新验证');
    const updated = link('打开更新后的预览 ↗');
    await updated.waitFor();
    await page.goto(source);
    await updated.waitFor();
    assert.equal(await updated.getAttribute('href'), replacement.url);
    assert.deepEqual(requests, []);
    const [popup] = await Promise.all([page.waitForEvent('popup'), updated.click()]);
    await popup.getByText('City search').waitFor();
    assert.deepEqual(requests, [replacement.port]);
    const now = await api.result('w');
    assert.equal(now.work.candidate, a.candidate);
    assert.equal(now.work.window, 2);
    assert.equal(now.passing, 0);
    assert(!now.accepted);
    await page.getByText('工作信息与更多操作', { exact: true }).click();
    await click('重新准备预览');
    await page.getByLabel('移除当前入口，不设置新地址').check();
    await page.getByLabel('变更原因').fill('试用结束');
    await click('更新入口并重新验证');
    await page.getByText(/预览入口已由/).waitFor();
    assert.equal(
      await page.locator('[href="' + replacement.url + '"],[href="' + old.url + '"]').count(),
      0,
    );
  },
);
