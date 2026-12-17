import assert from 'node:assert/strict';
import { join } from 'node:path';

// Continue the accepted team work with the original author and independent reviewer.
export async function feedbackBrowser({
  author,
  reviewer,
  button,
  submitVersion,
  approve,
  client,
}) {
  for (const page of [author, reviewer]) await page.setViewportSize({ width: 390, height: 860 });
  const id = new URL(reviewer.url()).hash.split('/').at(-1);
  const result = () => client.result(id);
  const initial = await result();
  assert.equal(initial.accepted, true);
  assert.equal(initial.issues.length, 0);
  assert(initial.cells.length > 1);
  const input = (name) => reviewer.getByLabel(name, { exact: true });
  const click = (label) => button(reviewer, label).click();
  const fits = async () =>
    assert(await reviewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const outgoing = [];
  const listen = (r) => outgoing.push({ method: r.method(), path: r.url(), body: r.postData() });
  reviewer.on('request', listen);
  const messages = () => outgoing.filter((r) => r.body);
  const onlyLocal = 'local-draft-971';
  const description = '切换出发地后旧名称再次出现';
  const reproduction = {
    before: '已选南站，列表与详情名称一致。',
    steps: ['选择北站', '打开第一条班次'],
    after: '列表显示北站，详情仍显示南站。',
  };
  await button(reviewer, '反馈问题').first().click();
  await input('重现步骤、预期和实际差异').fill(description);
  await reviewer.getByRole('checkbox', { name: '补充复现步骤与前后状态' }).check();
  await input('操作前的状态').fill(reproduction.before);
  await input('复现步骤，每行一步').fill(reproduction.steps.join('\n'));
  await input('操作后的实际结果').fill(onlyLocal);
  await click('预览反馈');
  const preview = reviewer.locator('#editor');
  await preview.getByText(onlyLocal, { exact: false }).first().waitFor();
  await click('返回修改');
  await input('操作后的实际结果').fill(reproduction.after);
  await click('预览反馈');
  await button(reviewer, '确认提交反馈').waitFor();
  const visible = await preview.innerText();
  for (const text of [description, reproduction.before, ...reproduction.steps, reproduction.after])
    assert(visible.includes(text));
  assert(!visible.includes(onlyLocal));
  assert(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.equal(messages().length, 0);
  assert.equal((await result()).work.seq, initial.work.seq);
  await click('确认提交反馈');
  const row = reviewer.locator('[data-feedback-id]');
  await row.waitFor();
  const reported = await result();
  const [issue] = reported.issues;
  assert.equal(reported.accepted, false);
  assert.equal(reported.work.seq, initial.work.seq + 1);
  assert.equal(messages().length, 1);
  const submitted = JSON.parse(messages()[0].body);
  assert.equal(submitted.type, 'feedback');
  assert.equal(issue.candidate, initial.work.candidate);
  assert.equal(issue.reporter, 'qa');
  assert.deepEqual(issue.reproduction, reproduction);
  assert.equal(issue.check, initial.cells[0].check);
  assert.equal(issue.combination, initial.cells[0].combination);
  const pending = async () => {
    assert.equal(await row.getAttribute('data-retest'), 'waiting');
    assert.equal(await button(reviewer, '确认已解决').count(), 0);
  };
  await pending();
  // The reporter has handed off the review. Their own unresolved report
  // should stay reachable even when their assigned queue is empty.
  const reports = (page) => page.getByRole('link', { name: '我反馈的问题', exact: true }).click();
  const none = (page) => page.getByText(/当前没有你提报且未解决的反馈/).waitFor();
  await reviewer.getByText('工作信息与更多操作').click();
  await click('交接审阅');
  await input('交接说明').fill('由下一位同事核对原问题');
  await click('确认交接');
  await button(reviewer, '认领审阅').waitFor();
  assert.equal((await result()).work.assigned, null);
  await reports(author);
  await none(author);
  await author.locator('nav [href="#incoming"]').click();
  await author.locator('[href="#incoming/' + id + '"]').click();
  await author.getByText('工作信息与更多操作').waitFor();
  await author.reload();
  const received = author.locator('[data-feedback-id]');
  await received.waitFor();
  assert.equal(await received.getAttribute('data-feedback-id'), issue.id);
  assert.deepEqual(await received.locator('ol li').allTextContents(), reproduction.steps);
  assert((await received.innerText()).includes(reproduction.after));
  const repairNote = async (changed) => {
    await button(author, '按这条反馈继续').click();
    const dialog = author.getByRole('dialog');
    const field = dialog.getByLabel('交接说明全文');
    await field.waitFor();
    const value = await field.inputValue();
    for (const expected of [
      issue.id,
      description,
      ...reproduction.steps,
      reproduction.after,
      issue.candidate,
    ])
      assert(value.includes(expected));
    assert(!value.includes(onlyLocal));
    if (changed) assert(value.includes('先核对差异'));
    assert(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
    await button(dialog, '取消').click();
  };
  const prior = (await result()).work.seq;
  await repairNote(false);
  assert.equal((await result()).work.seq, prior);
  await submitVersion(author, 'corrected');
  await repairNote(true);
  await reports(reviewer);
  const task = reviewer.locator('[href="#reported/' + id + '"]');
  await task.waitFor();
  await fits();
  await task.click();
  await row.locator('text=已有不同版本，请核对是否解决').waitFor();
  assert(await row.evaluate((el) => document.activeElement === el));
  assert.equal(await row.getAttribute('data-feedback-id'), issue.id);
  await fits();
  if (process.env.CLINX_SCREENSHOTS)
    await reviewer.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, 'clinx-reporter-390.png'),
    });
  await click('认领审阅');
  await reviewer.locator('nav [aria-current="page"][href="#home"]').waitFor();
  await reviewer.reload();
  await reviewer.getByRole('heading', { name: 'corrected', exact: true }).waitFor();
  const replacement = await result();
  assert.notEqual(replacement.work.candidate, issue.candidate);
  assert.equal(replacement.accepted, false);
  assert.equal(replacement.passing, 0);
  assert(replacement.cells.every((c) => !c.opinion));
  await pending();

  // An observation for a different check must not enable closing this issue.
  const source = '操作来源（提交者声明） · AI 操作';
  const observe = async (i, actual) => {
    await button(reviewer, '记录体验').nth(i).click();
    const operator = reviewer.getByRole('combobox', { name: '操作来源', exact: true });
    assert.equal(await operator.inputValue(), '');
    if (i === 0) await operator.selectOption({ label: 'AI 操作' });
    await input('实际看到了什么？').fill(actual);
    await input('在哪里体验的？').fill('班次列表页面');
    await reviewer.getByLabel('本项结果').selectOption('pass');
    await click('保存体验记录');
    await reviewer.getByText(actual, { exact: true }).first().waitFor();
    const { items } = JSON.parse(messages().at(-1).body);
    if (i === 0) assert.equal(items[0].operator, 'agent');
    else assert(!Object.hasOwn(items[0], 'operator'));
  };
  for (let i = 1; i < replacement.cells.length; i++)
    await observe(i, '修订版已核对第 ' + (i + 1) + ' 项');
  await pending();
  const actual = '切换后列表和第一条班次详情均显示北站。';
  await observe(0, actual);
  await reviewer.locator('[data-feedback-id][data-retest=ready]').waitFor();
  const ready = await result();
  assert.equal(ready.issues[0].retest.candidate, replacement.work.candidate);
  const verifiedCell = ready.cells.find(
    (c) => c.check === ready.issues[0].check && c.combination === ready.issues[0].combination,
  );
  const witness = verifiedCell.facts[ready.issues[0].retest.factIndex];
  assert.equal(witness.actual, actual);
  assert.equal(witness.operator, 'agent');
  assert.equal(ready.accepted, false);
  const comparison = await row.innerText();
  assert(comparison.includes(source));
  assert(
    (
      await reviewer.locator('section.entry').filter({ hasText: actual }).first().innerText()
    ).includes(source),
  );
  for (const text of [...reproduction.steps, reproduction.before, reproduction.after, actual])
    assert(comparison.includes(text));
  await fits();
  if (process.env.CLINX_SCREENSHOTS) {
    await row.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await reviewer.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, 'clinx-retest-390.png'),
    });
  }
  await author.reload();
  await author.locator('[data-feedback-id][data-retest=ready]').waitFor();
  assert.equal(await button(author, '确认已解决').count(), 0);
  await click('确认已解决');
  assert((await preview.innerText()).includes(source));
  await input('理由与依据').fill('按相同班次和切换步骤复验');
  const confirmed = reviewer.getByRole('checkbox', { name: '已按上述步骤在当前版本复验' });
  assert.equal(await confirmed.isChecked(), false);
  const writes = messages().length;
  await click('关闭本条反馈');
  assert(await confirmed.evaluate((field) => field.validity.valueMissing));
  assert.equal(messages().length, writes);
  assert.equal((await result()).work.seq, ready.work.seq);
  await confirmed.check();
  await click('关闭本条反馈');
  await reviewer.locator('[data-feedback-id][data-retest=verified]').waitFor();
  const closed = await result();
  assert.equal(closed.issues[0].resolved.on, replacement.work.candidate);
  assert.equal(closed.issues[0].resolved.by, 'qa');
  assert.equal(closed.accepted, false);
  const command = JSON.parse(messages().at(-1).body);
  assert.equal(command.type, 'close');
  assert.deepEqual(command.confirmed, {
    event: ready.issues[0].retest.event,
    finding: ready.issues[0].retest.finding,
  });
  await approve(reviewer);
  const accepted = await result();
  assert.equal(accepted.accepted, true);

  // A later review must not overwrite the facts recorded when closing the issue.
  const history = row.locator('[data-feedback-history]');
  const reads = () =>
    outgoing.filter(
      ({ path }) => new URL(path).pathname === '/api/works/' + id + '/feedback/' + issue.id,
    );
  const beforeRead = messages().length;
  assert.equal(reads().length, 0);
  assert.equal(await history.isVisible(), false);
  await button(row, '查看当时的复验').click();
  await history.filter({ hasText: actual }).waitFor();
  const saved = await history.innerText();
  for (const text of [
    '当时的复验记录',
    '报告版本 ' + issue.candidate.slice(0, 12),
    '复验版本 ' + replacement.work.candidate.slice(0, 12),
    initial.cells[0].criterion.when,
    initial.cells[0].criterion.expect,
    '提交账号 qa',
    source,
    '关闭人 qa',
    '当时实际结果',
    actual,
    '未核实实际加载的构建',
    '只读',
  ])
    assert(saved.includes(text), 'Missing from retest history: ' + text);
  assert.equal(await history.locator('form,input,textarea,select').count(), 0);
  await fits();
  if (process.env.CLINX_SCREENSHOTS) {
    await history.evaluate((e) => e.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await reviewer.screenshot({
      path: join(process.env.CLINX_SCREENSHOTS, 'clinx-retest-history-390.png'),
    });
  }
  await button(row, '收起当时的复验').click();
  await history.waitFor({ state: 'hidden' });
  assert.deepEqual(
    reads().map((request) => request.method),
    ['GET'],
  );
  assert.equal(messages().length, beforeRead);
  const reloaded = await result();
  assert.equal(reloaded.work.seq, accepted.work.seq);
  assert.equal(reloaded.accepted, true);
  assert(!JSON.stringify(outgoing).includes(onlyLocal));
  await reports(reviewer);
  await none(reviewer);
  assert.equal((await result()).work.seq, accepted.work.seq);
  console.log(
    '390px reporter inbox followed unresolved feedback after handoff on a different build, scoped it to the reporter and removed the resolved item.',
  );
  reviewer.off('request', listen);
  console.log(
    '390px team feedback passed. Local preview and correction, version handoff, same-check retest, reporter confirmation, fresh acceptance and read-only retest history verified.',
  );
}
