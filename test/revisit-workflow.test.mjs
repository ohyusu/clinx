import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { bytesHash, digest } from '../dist/identity.js';
import { TeamClient } from '../dist/remote.js';
import { serveRevisit } from '../dist/revisit/server.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { LocalDatabase } from '../dist/storage/database.js';
import { candidateId } from '../dist/verify.js';
import { content, goal, request, target, temp } from './helpers.mjs';

const executable = process.env.CLINX_BROWSER_EXECUTABLE;
const project = 'studio';
const bin = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
// A nondefault viewport catches a replacement that ignores the captured dimensions.
const initial = {
  work: 'w',
  browser: executable,
  check: 'color',
  combination: 'local',
  width: 375,
  height: 812,
};
const brief = {
  ...goal,
  title: '颜料色卡',
  detail: '筛选后查看所选颜色',
  executor: 'maker',
  reviewer: 'qa',
  independent: true,
  checks: [
    {
      id: 'color',
      subject: 'web',
      method: 'review',
      category: 'required',
      when: '只看有货，选择苔绿',
      expect: '展示苔绿的色样',
    },
  ],
  combinations: [
    {
      id: 'local',
      environment: 'offline',
      consumer: 'browser',
      data: 'paint-1',
      checks: ['color'],
    },
  ],
};

// The first build confuses the index in the filtered list with the index in all paints.
// Check a pixel of the actual swatch instead of trusting the playbook or the reviewer text.
function sample(fixed) {
  return Buffer.from(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <title>颜料色卡</title><style>body{margin:0}#sample{height:80px;background:#dddddd}</style>
  <div id="sample"></div><label><input type="checkbox">只看有货</label><div id="colors"></div>
  <script>
  const paints = [{name:'赤红',color:'#cc3333',stock:0},{name:'苔绿',color:'#339966',stock:1}];
  const check = document.querySelector('input'), list = document.querySelector('#colors');
  function draw() {
    const shown = check.checked ? paints.filter(p => p.stock) : paints;
    list.replaceChildren();
    shown.forEach((item, i) => {
      const b = document.createElement('button');
      b.textContent = item.name;
      b.onclick = () => document.querySelector('#sample').style.background = ${fixed ? 'item' : 'paints[i]'}.color;
      list.append(b);
    });
  }
  check.onchange = draw; draw();
  </script></html>`);
}

async function publish(maker, fixed) {
  const bytes = sample(fixed);
  const artifact = bytesHash(bytes);
  const delivery = content(fixed ? 'B' : 'A');
  delivery.summary = 'Offline palette';
  Object.assign(delivery.components[0], { source: artifact, artifact });
  const { work } = await maker.result('w');
  const event = await maker.attach(
    request('attach', {
      ...target(work),
      project,
      publisher: 'maker',
      publisherEpoch: 1,
      recipient: 'qa',
      recipientEpoch: 1,
      delivery,
      candidate: candidateId(delivery),
      window: 1,
      component: 'app',
      artifact,
      format: 'html',
      size: bytes.length,
      expiresAt: Date.now() + 600000,
    }),
    bytes.toString('base64'),
  );
  return { event: event.seq, candidate: event.candidate, artifact };
}

async function cliSession(cwd, origin, token, event, issue) {
  const child = spawn(
    process.execPath,
    [
      bin,
      'artifact',
      'revisit',
      'w',
      '--event',
      String(event),
      '--issue',
      issue,
      '--browser',
      executable,
      '--project',
      project,
      '--json',
    ],
    {
      cwd,
      env: { HOME: cwd, PATH: process.env.PATH, CLINX_TOKEN: token, CLINX_TEAM_ORIGIN: origin },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const lines = createInterface({ input: child.stdout });
  const exited = once(child, 'exit');
  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    try {
      return await exited;
    } finally {
      clearTimeout(timer);
      lines.close();
    }
  };
  try {
    const [line] = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(30000) }),
      exited.then(() => {
        throw Error('Review command exited before serving');
      }),
    ]);
    const reply = JSON.parse(line);
    assert(!reply.error, reply.error?.code);
    const address = new URL(reply.url);
    assert.equal(address.origin, 'http://127.0.0.1:' + reply.port);
    assert(address.hash && !address.href.includes(token));
    return { url: address.href, close: async () => assert.deepEqual(await close(), [0, null]) };
  } catch (err) {
    await close();
    throw err;
  }
}

async function visit(browser, session, examine) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const ui = (selector) => page.locator(selector);
  const ready = () => ui('#main[aria-busy=false]').waitFor();
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  async function act(name, permitted = true) {
    const [r] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/action' && r.request().method() === 'POST',
      ),
      click(name),
    ]);
    const state = await r.json();
    assert.equal(
      r.ok(),
      permitted,
      name + ' · ' + (state.code ?? '') + ' ' + (state.message ?? ''),
    );
    if (permitted) await ready();
    else await ui('#error').waitFor();
    return state;
  }
  async function tap(x, y, ok = true) {
    const img = ui('#image');
    await img.evaluate((el) => el.decode());
    const pos = await img.evaluate(
      (el, [x, y]) => {
        const box = el.getBoundingClientRect();
        return { x: (x * box.width) / el.naturalWidth, y: (y * box.height) / el.naturalHeight };
      },
      [x, y],
    );
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === '/api/action' && r.request().method() === 'POST',
      ),
      img.click({ position: pos }),
    ]);
    const body = await response.json();
    assert.equal(response.ok(), ok, body.message);
    assert.equal(response.request().postDataJSON().type, 'point');
    await ready();
    return body;
  }
  async function swatch(rgb) {
    const sample = await ui('#image').evaluate(async (img) => {
      await img.decode();
      const g = document.createElement('canvas').getContext('2d');
      g.drawImage(img, 0, 0);
      return [img.naturalWidth, img.naturalHeight, ...g.getImageData(30, 30, 1, 1).data];
    });
    assert.deepEqual(sample, [375, 812, ...rgb, 255]);
  }
  try {
    await page.goto(session.url);
    await ready();
    assert.equal(await ui('#image').isVisible(), false, 'No execution before approval');
    const capture = async (name) => {
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.CLINX_SCREENSHOTS)
        await page.screenshot({
          fullPage: true,
          path: join(process.env.CLINX_SCREENSHOTS, 'clinx-revisit-' + name + '.png'),
        });
    };
    async function checkPreview() {
      const scroll = ui('#dialog-scroll');
      const rects = () =>
        page.evaluate(() => {
          const bounds = (id) => document.getElementById(id).getBoundingClientRect();
          const body = bounds('dialog-scroll'),
            bar = bounds('dialog-actions'),
            confirm = bounds('confirm');
          return (
            body.top >= 0 &&
            body.height > 0 &&
            body.bottom <= bar.top + 1 &&
            bar.bottom <= innerHeight &&
            confirm.right <= innerWidth &&
            confirm.left >= 0 &&
            confirm.width > 0 &&
            confirm.height > 0 &&
            document.elementFromPoint(confirm.x + confirm.width / 2, confirm.y + confirm.height / 2)
              ?.id === 'confirm'
          );
        });
      await ui('#proof summary').click();
      for (const [width, height] of [
        [1200, 850],
        [320, 568],
        [568, 320],
        [390, 844],
      ]) {
        await page.setViewportSize({ width, height });
        await scroll.evaluate((el) => (el.scrollTop = 0));
        assert(await rects(), 'Visible, unobstructed confirm at ' + width + ' × ' + height);
        if (height === 320) {
          await ui('#scroll-hint').waitFor({ state: 'visible', timeout: 2000 });
          await scroll.focus();
          await page.keyboard.press('End');
          await page.waitForFunction(
            () => document.getElementById('dialog-scroll').scrollTop > 0,
            null,
            { timeout: 2000 },
          );
          assert(await rects(), 'Keyboard scrolling keeps the footer in view');
        }
      }
      await ui('#proof summary').click();
      await scroll.evaluate((el) => (el.scrollTop = 0));
    }
    await examine({ ui, click, act, swatch, capture, tap, checkPreview });
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await session.close();
  }
}

test(
  'revisit hands the last click back to the reviewer on the received build, honoring withdrawal',
  {
    skip: executable ? false : 'Set CLINX_BROWSER_EXECUTABLE for Chromium',
    timeout: 150000,
  },
  async (t) => {
    const db = new LocalDatabase(temp(t));
    t.after(() => db.close());
    const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
    const server = await serve({ team: true, db, project, artifacts: true });
    t.after(() => server.close());
    const { token: writer } = await setMember(db, project, admin, 'maker', ['contributor'], 0);
    const { token: reader } = await setMember(db, project, admin, 'qa', ['reviewer'], 0);
    const maker = new TeamClient(server.origin, project, writer);
    // Drop the report reply only after the team service has committed it.
    // The local reviewer must recover the original operation without a second write.
    const writes = [],
      lookups = [];
    class InterruptedReviewer extends TeamClient {
      async apply(command, manual) {
        writes.push(command.requestId);
        const receipt = await super.apply(command, manual);
        if (command.type === 'feedback' && writes.length === 1) throw Error('Lost reply');
        return receipt;
      }
      async receipt(id) {
        lookups.push(id);
        return super.receipt(id);
      }
    }
    const qa = new InterruptedReviewer(server.origin, project, reader);
    await maker.apply(request('open', { expected: 0, goal: brief }));
    const browser = await chromium.launch({ executablePath: executable });
    t.after(() => browser.close());
    const a = await publish(maker, false);
    const before = '全部颜色可见';
    const after = '点击苔绿，色样却显示赤红';
    const actual = '重新筛选并选择后显示苔绿';
    const steps = ['勾选「只看有货」', '点击「苔绿」'];

    await visit(
      browser,
      await serveRevisit(qa, { ...initial, event: a.event, candidate: a.candidate }),
      async ({ ui, act, click, swatch, capture, tap }) => {
        await act('运行这份文件');
        await swatch([221, 221, 221]);
        const empty = await tap(130, 40, false);
        assert.equal(empty.code, 'SCENE_POINT');
        const filtered = await tap(38, 91);
        assert.deepEqual(filtered.steps, steps.slice(0, 1));
        assert.equal(await ui('#controls').getByText('赤红', { exact: true }).count(), 0);
        await act('苔绿');
        await swatch([204, 51, 51]);
        await capture('first');
        await click('反馈问题');
        await ui('input[name=before]').fill(before);
        await ui('input[name=after]').fill(after);
        await click('预览反馈');
        const preview = await ui('#preview').textContent();
        for (const expected of [a.candidate, before, ...steps, after])
          assert(preview.includes(expected));
        assert.equal((await maker.result('w')).issues.length, 0);
        const sent = await act('提交反馈');
        await ui('#done').waitFor();
        const record = await ui('#receipts').textContent();
        assert.deepEqual(sent.steps, steps);
        for (const value of [before, after, ...steps]) assert(record.includes(value), value);
        assert.deepEqual(sent.receipts, [{ type: 'report', before, after, event: a.event + 1 }]);
        assert.equal(sent.view, null);
      },
    );
    assert.equal(writes.length, 1);
    assert.deepEqual(lookups, writes);
    const original = await maker.result('w');
    assert.equal(original.issues.length, 1);
    const issue = original.issues[0];
    assert.equal(issue.candidate, a.candidate);
    assert.equal(issue.reporter, 'qa');
    assert.deepEqual(issue.reproduction, {
      before,
      steps,
      after,
      scene: {
        event: a.event,
        artifact: a.artifact,
        component: 'app',
        width: 375,
        height: 812,
        actions: [
          { kind: 'checkbox', name: '只看有货', checked: false },
          { kind: 'button', name: '苔绿' },
        ],
      },
    });
    const wrong = structuredClone(issue.reproduction);
    wrong.scene.artifact = 'a'.repeat(64);
    await assert.rejects(
      new TeamClient(server.origin, project, reader).apply(
        request('feedback', {
          ...target(original.work),
          issue: { check: 'color', combination: 'local', description: after, reproduction: wrong },
        }),
      ),
      { code: 'ARTIFACT_MISMATCH' },
    );
    assert.equal((await maker.result('w')).work.seq, original.work.seq);
    const b = await publish(maker, true);
    assert.notEqual(a.candidate, b.candidate);
    const revisit = { work: 'w', browser: executable, issue: issue.id };
    await assert.rejects(serveRevisit(qa, { ...revisit, event: b.event, candidate: a.candidate }), {
      code: 'REVISIT_STALE',
    });
    await assert.rejects(serveRevisit(qa, { ...revisit, event: a.event }), {
      code: 'REVISIT_STALE',
    });

    await visit(
      browser,
      await cliSession(temp(t), server.origin, reader, b.event, issue.id),
      async ({ ui, act, click, swatch, capture, tap, checkPreview }) => {
        assert((await ui('#previous').textContent()).includes(after));
        const restored = await act('回到上次操作前');
        assert.equal(restored.candidate, b.candidate);
        assert.equal(restored.artifact, b.artifact);
        assert.deepEqual(restored.steps, steps.slice(0, -1));
        assert.equal(restored.next, steps[1]);
        assert.equal(await ui('#controls button.primary').textContent(), '苔绿');
        assert.deepEqual(await ui('#controls button').allTextContents(), [
          '取消勾选 只看有货',
          '苔绿',
        ]);
        assert.equal(
          await ui('#controls button.primary').getAttribute('data-index'),
          String(restored.nextIndex),
        );
        assert.equal(restored.canClose, false);
        assert.equal(restored.canRecord, false);
        await capture('before-last');
        assert.equal(await ui('#controls').getByText('赤红', { exact: true }).count(), 0);
        await swatch([221, 221, 221]);
        assert.equal((await maker.result('w')).work.seq, b.event);
        await click('原始尺寸');
        await ui('#screen').evaluate((el) => el.scrollTo(6, 45));
        const observed = await tap(19, 116);
        assert.deepEqual(observed.steps, steps);
        await swatch([51, 153, 102]);
        await ui('#history summary').click();
        assert(
          await ui('#decision').evaluate((el) =>
            Boolean(
              el.compareDocumentPosition(document.getElementById('original')) &
                Node.DOCUMENT_POSITION_FOLLOWING,
            ),
          ),
        );
        await capture('result');
        await click('登记观察');
        await ui('body').getByLabel('观察结果', { exact: true }).selectOption({ label: '通过' });
        await ui('textarea[name=actual]').fill(actual);
        assert.equal(await ui('select[name=operator]').inputValue(), '');
        await ui('body').getByLabel('操作来源', { exact: true }).selectOption({ label: 'AI 操作' });
        await click('预览观察');
        assert((await ui('#preview').textContent()).includes(actual));
        assert.equal((await maker.result('w')).work.seq, b.event);
        await checkPreview();
        assert((await ui('#preview').textContent()).includes('AI 操作'));
        await capture('decision');
        await click('返回修改');
        assert.equal(await ui('textarea[name=actual]').inputValue(), actual);
        await click('预览观察');
        const received = await act('提交观察');
        assert.deepEqual(received.receipts, [
          { type: 'record', event: b.event + 1, actual, outcome: 'pass', operator: 'agent' },
        ]);
        assert((await ui('#receipts').textContent()).includes(actual));
        const recorded = await qa.result('w');
        assert.equal(recorded.issues[0].resolved, null);
        assert.equal(recorded.issues[0].retest.state, 'ready');
        assert.equal(recorded.accepted, false);
        await click('关闭反馈');
        const citation = '引用观察 #' + (b.event + 1);
        await click(citation);
        const reason = ui('textarea[name=reason]');
        assert.equal(await reason.inputValue(), citation + ' 作为本次按原步骤复验的依据。');
        assert(!(await ui('input[name=confirmed]').isChecked()));
        assert(!(await ui('#preview').isVisible()));
        await reason.fill('相同动作确认所见色样与所选一致');
        await click(citation);
        assert.equal(await reason.inputValue(), '相同动作确认所见色样与所选一致');
        assert.equal((await qa.result('w')).work.seq, b.event + 1);
        await ui('input[name=confirmed]').check();
        await click('预览关闭理由');
        assert((await ui('#preview').textContent()).includes(actual));
        await checkPreview();
        const closed = await act('确认关闭');
        assert.deepEqual(closed.receipts, [
          ...received.receipts,
          { type: 'close', event: b.event + 2, reason: '相同动作确认所见色样与所选一致' },
        ]);
        assert.equal(closed.view, null);
        assert.deepEqual(closed.steps, steps);
        const receipt = await ui('#receipts').textContent();
        for (const value of [actual, ...steps, after, closed.receipts[1].reason])
          assert(receipt.includes(value), value);
        assert(receipt.includes('AI 操作'));
        assert(!receipt.includes('人工观察'));
        await capture('receipts');
        assert.equal(closed.message, '');
        await ui('#done').waitFor();
      },
    );
    const proof = await qa.feedback('w', issue.id);
    assert.equal(proof.issue.candidate, a.candidate);
    assert.equal(proof.issue.resolved.on, b.candidate);
    assert.equal(proof.issue.resolved.kind, 'verified');
    assert.equal(proof.observation.producer, 'qa');
    assert.equal(proof.observation.operator, 'agent');
    assert.equal(proof.observation.method, 'review');
    assert.equal(proof.observation.actual, actual);
    assert.deepEqual(proof.observation.loaded, [{ id: 'app', artifact: b.artifact }]);
    assert.equal(proof.closure.retest.finding, digest(proof.observation));
    assert.equal((await maker.result('w')).accepted, false);
    assert(!JSON.stringify(await maker.history('w', 0)).includes('iVBORw0KGgo'));

    // Open a fresh review on B, then remove the share while it is on screen.
    await visit(
      browser,
      await serveRevisit(qa, { ...initial, event: b.event }),
      async ({ ui, act }) => {
        await act('运行这份文件');
        const removed = await maker.apply(
          request('detach', {
            ...target((await maker.result('w')).work),
            event: b.event,
            component: 'app',
            artifact: b.artifact,
            reason: 'End the review',
          }),
        );
        const stale = await act('更新画面', false);
        assert(!stale.view);
        assert(!JSON.stringify(stale).includes('iVBORw0KGgo'));
        assert.equal(stale.code, 'REVISIT_STALE');
        assert.equal(await ui('#image').getAttribute('src'), null);
        assert.equal(await ui('#main').isVisible(), false);
        assert.equal(await ui('#retry').isVisible(), false);
        assert.equal((await maker.result('w')).work.seq, removed.seq);
      },
    );
  },
);
