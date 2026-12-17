import assert from 'node:assert/strict';
import { join } from 'node:path';
import { content, request } from '../test/helpers.mjs';
import { Workspace } from '../dist/task.js';

// Delay the first command before it reaches the server. Change only responses
// after the real server has written a receipt. Read the ledger independently.
export async function receiptBrowser({ browser, db, url, button }) {
  const workspace = new Workspace(db, 'local', { mode: 'personal' });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(12000);
  const replies = [],
    writes = [],
    lookups = [],
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => {
    if (r.url().endsWith('/api/commands')) writes.push(r.postDataJSON());
  });
  page.on('response', (r) => {
    const path = new URL(r.url()).pathname;
    if (path === '/api/commands') replies.push(r.status());
    if (path.startsWith('/api/operations/')) lookups.push([path.split('/').at(-1), r.status()]);
    else if (r.status() >= 400) errors.push([r.status(), path]);
  });
  const gate = Promise.withResolvers();
  const late = Promise.withResolvers();
  const releaseOld = Promise.withResolvers();
  const pending = page.locator('.pending:visible');
  const inspect = () => button(pending, '查询原操作').click();
  const entry = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('pending/local/self')));
  async function retained(command, message, where = 'main') {
    const panel = page.locator(where + ' .pending:visible');
    await panel.getByText(message).waitFor();
    assert((await panel.innerText()).includes(command.requestId));
    assert.equal(await pending.count(), 1);
    const record = await entry();
    assert.equal(record.requestId, command.requestId);
    assert.equal(record.work, command.work);
    assert(!JSON.stringify(record).includes(command.goal?.detail ?? command.issue.description));
    assert(
      await panel.evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    // A button outside the visible area would still pass Playwright's
    // visibility check and be scrolled into view automatically by click().
    const action = button(panel, '查询原操作');
    assert(
      await action.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const center = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !!center && el.contains(center);
      }),
      'The lookup action is outside the visible panel',
    );
    const status = await page.locator('#message').innerText();
    assert(
      !status.includes('已保存') && !status.includes('第 ' + (command.expected + 1) + ' 次变更'),
    );
  }
  async function recover(command) {
    const receipt = await workspace.receipt(command.requestId);
    assert.equal(receipt.type, command.type);
    assert.equal(receipt.work, command.work);
    assert.equal(receipt.seq, command.expected + 1);
    await inspect();
    await page
      .locator('#message')
      .filter({ hasText: '已确认第 ' + receipt.seq + ' 次变更' })
      .waitFor();
    await pending.waitFor({ state: 'hidden' });
    assert.equal(await entry(), null);
    await page.waitForURL((u) => u.hash === '#work/' + command.work);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    return receipt;
  }
  const uncertain = '上一次提交的结果待核对。';
  const waiting = '正在等待提交回执，请勿重复提交。';
  try {
    await page.goto(url);
    const goal = '改正出发地名称中的错别字';
    await page.getByLabel('你希望用户能做什么？').fill(goal);
    await button(page, '查看建议').click();
    await page.getByRole('heading', { name: '确认工作目标' }).waitFor();
    await page.route(
      '**/api/commands',
      async (route) => {
        if (!(await gate.promise)) return route.abort();
        const response = await route.fetch();
        const saved = await response.json();
        await route.fulfill({ response, json: { ...saved, seq: saved.seq + 1 } });
      },
      { times: 1 },
    );
    const start = button(page, '保存工作');
    await start.click();
    await pending.getByText(waiting).waitFor();
    const opened = writes[0];
    assert.equal(opened.type, 'open');
    await retained(opened, waiting);
    assert(await start.isDisabled());
    assert.equal(await button(pending, '已人工核对，移除提示').count(), 0);
    await inspect();
    await retained(opened, '暂未查到回执，操作仍可能在途。请稍后再查，不要重复提交。');
    assert.deepEqual(lookups, [[opened.requestId, 404]]);
    assert.equal(await page.getByLabel('工作名称').inputValue(), opened.goal.title);
    gate.resolve(true);
    await page
      .getByText(/未能确认操作回执/)
      .first()
      .waitFor();
    await retained(opened, uncertain);
    assert(await start.isDisabled());
    assert.equal(await page.getByText('等待第一份成果').count(), 0);
    await page.reload();
    await retained(opened, uncertain);
    await page.route(
      '**/api/operations/' + opened.requestId,
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), type: 'feedback' } });
      },
      { times: 1 },
    );
    await inspect();
    await retained(opened, '回执与原操作不符，请保留操作号继续核对。');
    const saved = await recover(opened);
    await page.getByText('等待第一份成果').waitFor();
    assert.deepEqual(writes, [opened]);
    const version = await workspace.apply(
      request(
        'deliver',
        { rev: saved.rev, expected: saved.seq, content: content('班次反馈核对') },
        saved.work,
      ),
    );
    await page.reload();
    await page.getByRole('heading', { name: '班次反馈核对', exact: true }).waitFor();

    const feedback = [];
    const scenarios = [
      ['wrong', '打开详情后出现旧名称'],
      ['slow', '换站后列表未更新'],
      ['lost', '关闭后重新进入仍显示旧名称'],
    ];
    await page.route('**/api/commands', async (route) => {
      const body = route.request().postDataJSON();
      const mode = scenarios.find(([, text]) => text === body.issue?.description)?.[0];
      const response = await route.fetch();
      if (mode === 'lost') return route.abort('failed');
      if (mode === 'slow')
        return (await late.promise) ? route.fulfill({ response }) : route.abort();
      const receipt = await response.json();
      await route.fulfill({ response, json: { ...receipt, candidate: '0'.repeat(64) } });
    });
    for (const [mode, description] of scenarios) {
      const lost = mode === 'lost',
        slow = mode === 'slow';
      await button(page, '反馈问题').first().click();
      const draft = page.getByLabel('重现步骤、预期和实际差异');
      await draft.fill(description);
      const submit = button(page, '提交反馈');
      await submit.click();
      const dialog = page.locator('dialog[open]');
      await dialog
        .getByText(slow ? waiting : lost ? /暂时无法连接工作区/ : /未能确认操作回执/)
        .first()
        .waitFor();
      const command = writes.at(-1);
      assert.equal(command.type, 'feedback');
      assert.equal(command.candidate, version.candidate);
      assert.equal(command.issue.description, description);
      await retained(command, slow ? waiting : uncertain, 'dialog[open]');
      if (slow) assert(await submit.isDisabled());
      if (lost) {
        // The previous write was independently confirmed while its response
        // was withheld. It cannot erase a subsequent unresolved submission.
        const previous = feedback.at(-1);
        const response = page.waitForResponse(
          (r) =>
            r.url().endsWith('/api/commands') &&
            r.request().postDataJSON().requestId === previous.requestId,
        );
        late.resolve(true);
        await (await response).finished();
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        await retained(command, uncertain, 'dialog[open]');
      }
      assert.equal(await draft.inputValue(), description);
      assert(await submit.isDisabled());
      assert(await button(pending, '查询原操作').isEnabled());
      // Even implicit submission must not send another copy of a pending operation.
      await dialog.locator('form').evaluate((form) => form.requestSubmit());
      await retained(command, slow ? waiting : uncertain, 'dialog[open]');
      feedback.push(command);
      assert.deepEqual(writes, [opened, ...feedback]);
      if (lost) {
        if (process.env.CLINX_SCREENSHOTS)
          await page.screenshot({
            path: join(process.env.CLINX_SCREENSHOTS, 'clinx-receipt-390.png'),
          });
        await page.reload();
        await retained(command, uncertain);
      }
      await recover(command);
      await page.getByText(description, { exact: true }).first().waitFor();
    }
    assert.deepEqual(lookups, [
      [opened.requestId, 404],
      [opened.requestId, 200],
      [opened.requestId, 200],
      ...feedback.map((c) => [c.requestId, 200]),
    ]);
    assert.deepEqual(writes, [opened, ...feedback]);
    const history = await workspace.history(opened.work);
    assert.equal(history.watermark, 5);
    assert.deepEqual(
      history.items.map((r) => r.receipt.requestId),
      [opened.requestId, version.requestId, ...feedback.map((c) => c.requestId)],
    );
    assert.deepEqual(replies, [200, 200, 200]);
    assert.deepEqual(errors, []);
    console.log(
      '390px operation recovery passed. In-flight 404, wrong sequence, type and candidate, late reply during a new unresolved submission, lost reply, draft retention, reload and one effect per submission.',
    );

    // Resolving A must not submit or discard a new, unsubmitted draft B, even
    // when both were opened on the same work, version and check. Reopen the
    // same dialog, rather than navigating to a second work or reloading it.
    for (const [hold, description, text] of [
      [false, '改签后站名仍是旧名称', '未提交的另一条反馈，列表时间不正确'],
      [true, '再次筛选后途经站丢失', '未提交的另一条反馈，无法返回第一页'],
    ]) {
      const dialog = page.locator('dialog[open]');
      const draft = dialog.getByLabel('重现步骤、预期和实际差异');
      const submit = button(dialog, '提交反馈');
      await button(page, '反馈问题').first().click();
      await draft.fill(description);
      const committed = Promise.withResolvers();
      await page.route(
        '**/api/commands',
        async (route) => {
          const response = await route.fetch({ timeout: 10000 }).catch(() => null);
          committed.resolve(response?.status());
          if (!response || !hold || !(await releaseOld.promise)) return route.abort('failed');
          return route.fulfill({ response });
        },
        { times: 1 },
      );
      const [sent] = await Promise.all([
        page.waitForRequest((r) => r.url().endsWith('/api/commands')),
        submit.click(),
      ]);
      const command = sent.postDataJSON();
      assert.equal(command.type, 'feedback');
      assert.equal(command.issue.description, description);
      assert.equal(command.work, opened.work);
      assert.equal(command.candidate, version.candidate);
      assert.equal(await committed.promise, 200);
      const receipt = await workspace.receipt(command.requestId);
      assert.equal(receipt.seq, command.expected + 1);
      assert.equal(receipt.type, 'feedback');
      assert.equal(receipt.work, opened.work);
      feedback.push(command);
      const pendingMessage = hold ? waiting : uncertain;
      await retained(command, pendingMessage, 'dialog[open]');
      assert(await submit.isDisabled());
      assert.equal(await draft.inputValue(), description);
      await button(dialog, '取消').click();
      await retained(command, pendingMessage);
      await button(page, '反馈问题').first().click();
      await retained(command, pendingMessage, 'dialog[open]');
      assert.equal(await draft.inputValue(), '');
      await draft.fill(text);
      assert(!JSON.stringify(await entry()).includes(text));
      const routeBeforeLookup = page.url();
      await inspect();
      await dialog
        .getByRole('status')
        .filter({ hasText: '原操作已确认' })
        .filter({ hasText: '当前输入已保留' })
        .first()
        .waitFor();
      async function draftIntact(expected) {
        assert.equal(page.url(), routeBeforeLookup);
        assert.equal(await entry(), null);
        assert.equal(await button(dialog, '查询原操作').count(), 0);
        assert.equal(await dialog.count(), 1);
        assert(await draft.isEditable());
        assert.equal(await draft.inputValue(), expected);
        assert.deepEqual(writes, [opened, ...feedback]);
      }
      await draftIntact(text);
      const edited = text + '，仅暂存在表单';
      await draft.fill(edited);
      if (hold) {
        // Read A's real receipt before releasing the delayed POST response.
        const reply = page.waitForResponse(
          (r) =>
            r.url().endsWith('/api/commands') &&
            r.request().postDataJSON().requestId === command.requestId,
        );
        releaseOld.resolve(true);
        const original = await reply;
        assert.equal(original.status(), 200);
        assert.deepEqual(await original.json(), receipt);
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
      }
      await draftIntact(edited);
      await button(dialog, '取消').click();
      await page.reload();
      await page.getByText(description, { exact: true }).first().waitFor();
    }
    assert.deepEqual(
      lookups.slice(-2),
      feedback.slice(-2).map((c) => [c.requestId, 200]),
    );
    assert.equal(lookups.length, 3 + feedback.length);
    assert.deepEqual(writes, [opened, ...feedback]);
    assert.deepEqual(replies, [200, 200, 200, 200]);
    const settled = await workspace.history(opened.work);
    assert.equal(settled.watermark, 7);
    assert.deepEqual(
      settled.items.map((r) => r.receipt.requestId),
      [opened.requestId, version.requestId, ...feedback.map((c) => c.requestId)],
    );
    assert.deepEqual(errors, []);
    console.log(
      '390px separate drafts passed. Losing or delaying the original response did not close, submit or clear a second feedback form when the first receipt was recovered.',
    );
  } finally {
    gate.resolve(false);
    late.resolve(false);
    releaseOld.resolve(false);
    await page.close();
  }
}
