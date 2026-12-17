import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export async function briefBrowser({ makePage, button, url }) {
  const page = await makePage(390, url);
  const outgoing = [];
  page.on('request', (r) => outgoing.push([r.url(), r.postData()]));
  const onlyLocal = 'local-record-48321';
  const name = 'private-notes.md';
  const requirement = '当用户翻到第二页时，显示筛选后的第三条记录。';
  const protect = '保护项：清空筛选后，保留原有排序。';
  const question = '未点应用时是否切换筛选条件？';
  const decision = '未点击应用时沿用已提交的筛选。';
  const initial = [
    '# 班次筛选',
    requirement,
    question,
    protect,
    onlyLocal,
    '<img src="/should-never-load" alt="local-file">',
  ].join('\r\n');
  const sha = (v) => createHash('sha256').update(v).digest('hex');
  const labeled = (label) => page.getByLabel(label, { exact: true });
  const click = (label) => button(page, label).click();
  const select = (idx) => labeled('选用第 ' + idx + ' 行').check();
  const summary = (title) => page.locator('summary').filter({ hasText: title }).first().click();
  const send = () =>
    outgoing
      .filter(([u]) => u.endsWith('/api/assess') || u.endsWith('/api/commands'))
      .map(([, body]) => JSON.parse(body));
  const noLeak = () => {
    assert(!JSON.stringify(outgoing).includes(onlyLocal));
    assert(!JSON.stringify(outgoing).includes(name));
    assert(!JSON.stringify(outgoing).includes('should-never-load'));
  };
  const fits = async () =>
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await summary('从文档选择需求');
  await labeled('选择 Markdown 或 TXT 文件').setInputFiles({
    name,
    mimeType: 'text/markdown',
    buffer: Buffer.from(initial),
  });
  await select(5);
  await labeled('第 5 行的用途').selectOption('requirement');
  assert.equal(await labeled('你希望用户能做什么？').inputValue(), onlyLocal);
  await labeled('选用第 5 行').uncheck();
  assert.equal(await labeled('你希望用户能做什么？').inputValue(), '');
  await select(2);
  await select(3);
  await select(4);
  await click('查看建议');
  await page.getByRole('alert').waitFor();
  assert.equal(send().length, 0);
  await labeled('第 3 行的决定').fill(decision);
  await fits();
  if (process.env.CLINX_SCREENSHOTS) {
    await page.locator('.brief-loaded').scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(process.env.CLINX_SCREENSHOTS, 'clinx-brief-390.png') });
  }
  await click('查看建议');
  await page.getByRole('heading', { name: '确认工作目标' }).waitFor();
  assert.equal(send().length, 1);
  const before = send()[0];
  assert.equal(before.brief.digest, sha(initial));
  assert.deepEqual(
    before.brief.items.map((i) => i.line),
    [2, 3, 4],
  );
  assert.equal(before.brief.items[1].answer, decision);
  assert.equal(before.goal, requirement);
  assert.equal(before.goalSource, 'selection');
  assert.equal(await page.getByLabel('完成到哪一步').inputValue(), 'change');
  await summary('已选需求原文');
  await fits();
  const edited = '第二页只有筛选内的第三条班次。';
  await labeled('应该出现什么结果').first().fill(edited);
  await click('保存工作');
  await page.getByText('等待第一份成果').waitFor();
  const opened = send()[1];
  assert.equal(opened.type, 'open');
  assert.equal(opened.goal.checks[0].expect, edited);
  assert.equal(opened.goal.checks[2].category, 'protect');
  assert.equal(opened.goal.checks.filter((c) => c.category !== 'explore').length, 3);
  await page.reload();
  await summary('已选需求原文');
  assert((await page.locator('.brief-summary').innerText()).includes(decision));
  await summary('工作信息与更多操作');
  await click('依据文档修订');
  const revised = [
    '# 本周规则',
    '# 班次',
    requirement,
    '当用户翻到末页时，显示没有更多班次。',
    onlyLocal,
  ].join('\n');
  await labeled('粘贴需求原文').fill(revised);
  await click('解析粘贴内容');
  await page.getByText('核对原有的 3 条引用', { exact: true }).waitFor();
  await page.getByText('位置变化', { exact: true }).waitFor();
  assert.equal(await page.getByText('未找到原文', { exact: true }).count(), 2);
  assert.equal(await page.locator('.brief-picker input:checked').count(), 0);
  await select(3);
  await select(4);
  await click('查看修订影响');
  await page.getByText(/有 2 项旧要求未匹配/).waitFor();
  assert.equal(
    await page.locator('#rehearsal').count(),
    0,
    'A document edit must not add a new unresolved decision',
  );
  assert.equal(send().length, 3);
  assert.equal(send()[2].goalSource, undefined);
  await fits();
  assert.equal(await labeled('应该出现什么结果').first().inputValue(), edited);
  await labeled('变更原因').fill('增加末页行为并保留原有要求');
  await click('保存新修订');
  await page.getByText('等待第一份成果').waitFor();
  const updated = send()[3];
  assert.equal(updated.type, 'revise');
  assert.equal(updated.expected, 1);
  assert.equal(updated.work, opened.work);
  assert.equal(updated.goal.pendingRule, undefined);
  assert.equal(updated.goal.decision, undefined);
  assert.equal(updated.goal.brief.digest, sha(revised));
  assert.equal(updated.goal.checks[0].id, opened.goal.checks[0].id);
  assert.equal(updated.goal.checks[0].origin.line, 3);
  assert.equal(updated.goal.checks.filter((c) => c.category !== 'explore').length, 4);
  await page.reload();
  await summary('已选需求原文');
  const current = await page.locator('.brief-summary').innerText();
  assert(current.includes(sha(revised).slice(0, 12)) && !current.includes(decision));
  noLeak();
  await page.close();
  console.log(
    '390px team document journey passed. Selected lines only, answered question, retained edited behavior, moved citations, two unmatched checks and one newly added requirement verified after reload.',
  );
}
