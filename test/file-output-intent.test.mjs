import test from 'node:test';
import assert from 'node:assert/strict';
import { inferIntent, shouldTraceFileOutput } from '../dist/context/intent.js';
import { assess } from '../dist/inspect.js';
import { draftGoal } from '../dist/status.js';

test('file retries inspect the actual output against uninterrupted input and protect legitimate duplicates', async () => {
  const goal = '导出中断后重试会多出一行，正常导出别变';
  const a = await assess({ goal, roots: [] });
  assert.equal(a.mode, 'static');
  assert.equal(a.intent.authority, 'read-only');
  assert.equal(a.intent.adopted, false);
  assert(a.intent.protect.some((text) => text.includes('正常导出别变')));
  assert.deepEqual(
    a.cases.map((c) => c.id),
    ['file-output-positive', 'file-output-counterexample', 'file-output-neighbor'],
  );
  const [normal, retry, guard] = a.cases;
  assert.match(normal.when, /正常/);
  assert.match(retry.when, /中断.*重试.*最终文件/);
  assert.match(retry.expect, /不重复.*不遗漏/);
  assert.match(guard.expect, /相同行/);
  assert.match(guard.expect, /格式不变/);
  assert(a.cases.every((c) => c.state === 'proposed' && c.observe.includes('打开最终文件')));
  assert.doesNotMatch(JSON.stringify([a.intent.questions, a.cases]), /换消息编号|幂等|账本/);
  const proposed = draftGoal(a, { actor: 'self' }, true);
  assert.equal(proposed.checks.find((c) => c.when === guard.when).category, 'protect');
});

test('transfer failures work across languages without treating every export or retry as a file', () => {
  for (const text of [
    '下载到一半断网，重试后多了一条记录',
    '修复报表导出的重复行',
    '点重试下载按钮后多出一行',
    'Rows are duplicated in the CSV.',
    'Retry interrupted downloads without losing bytes.',
    '重新下载文件时不能漏写内容',
    'Fix duplicate rows in a CSV export.',
    'The file download was interrupted. Resume should preserve the data.',
    'Retrying the download must not duplicate lines.',
    'XLSX 文件断点续传时不能重复记录',
    'Resume the interrupted TSV download without extra rows.',
  ]) {
    assert(shouldTraceFileOutput(text), text);
    const result = inferIntent(text);
    assert.deepEqual(
      result.cases.map((c) => c.id),
      ['file-output-positive', 'file-output-counterexample', 'file-output-neighbor'],
      text,
    );
    for (const bad of ['export', 'write', 'ledger', 'idempotency'])
      assert(!result.terms.includes(bad), text);
  }
});

test('the file rule stays out of labels, scope exclusions, ordinary exports and unrelated retries', () => {
  for (const text of [
    '无需实现导出重试，只修正文案',
    '只改下载的重试按钮颜色',
    '把按钮文案从「导出中断后重试」改为「重新下载」',
    '新增下载按钮',
    '不要重试导出',
    '不允许下载失败时自动重试',
    '支持 CSV 导出',
    '导出功能保持不变，通知发送失败后重试',
    '下载完成后，支付重试要幂等',
    '导出成功消息重试后重复发送',
    'Do not implement download retries.',
    'Rename the retry download button',
    'Export data. Retry sending a notification.',
    'export function retry() {}',
  ]) {
    assert.equal(shouldTraceFileOutput(text), false, text);
    assert(!inferIntent(text).cases.some((c) => c.id.startsWith('file-output-')), text);
  }
  for (const text of [
    '无需实现导出重试',
    '只改下载重试按钮颜色',
    'Rename the retry download button',
    'Do not implement download retries.',
  ])
    assert(!inferIntent(text).cases.some((c) => c.id.startsWith('once-')), text);
});

test('keep investigations read-only and independent business retries in scope', () => {
  const diagnostic = inferIntent('只读调查为什么导出中断后重试会重复行，不改代码');
  assert.equal(diagnostic.intent.finish, 'diagnosis');
  assert(diagnostic.cases.some((c) => c.id === 'file-output-counterexample'));
  const changed = inferIntent('重试下载时源数据有变化，怎么确定导出范围？');
  assert(changed.intent.questions.some((q) => q.includes('原批次')));
  for (const text of [
    '同一业务发生的消息重投',
    'Retry duplicate payments after a failed export notification',
    '下载中断后重试，同时处理消息重投',
  ]) {
    assert(
      inferIntent(text).cases.some((c) => c.id === 'once-counterexample'),
      text,
    );
  }
  const combined = inferIntent('下载中断后重试，同时支持两端离线同步');
  assert(combined.cases.some((c) => c.id === 'sync-positive'));
  assert(combined.cases.some((c) => c.id === 'file-output-positive'));
});

test('a short continuation can refer to an unfinished file without repeating its name', () => {
  for (const goal of [
    '明细导出到一半断掉，重跑会多一行。帮我查一下原文件是怎么续写的，正常生成的顺序别变。',
    '跑日结的打包命令时进程被中断，重试导出后文件里有一条记录重复了。先帮我定位写入和恢复进度的代码。',
    '导出中断，任务重试时会重复落盘。麻烦只读找一下写出模块和负责前后顺序的代码。',
    '下载 CSV 到一半。重新跑时多出两行。查一下原因。',
    '定位报表导出中的多余记录。',
  ]) {
    assert(shouldTraceFileOutput(goal), goal);
    const result = inferIntent(goal);
    assert.equal(result.intent.finish, 'diagnosis', goal);
    assert.deepEqual(
      result.cases.map((c) => c.id),
      ['file-output-positive', 'file-output-counterexample', 'file-output-neighbor'],
      goal,
    );
  }
  assert.equal(inferIntent('定位并修复文件下载断线后多两行').intent.finish, 'change');
  for (const goal of [
    '导出报表，重试登录后仍然失败',
    '明细导出已完成。重试支付后有一笔记录重复了。',
    '只改导出按钮文案，任务重试后多了一行日志。',
    '任务执行到一半断掉，重跑以后多一行。',
    'Export the report. Retry the failed login.',
  ])
    assert.equal(shouldTraceFileOutput(goal), false, goal);
});

test('power loss and a repeated operation belong to the file unless another action takes over', () => {
  for (const goal of [
    '导出明细进行到一半系统重启，再打开任务就多打一行',
    '报表导出时关机，重试文件会重复一行',
    'My laptop rebooted halfway through a CSV export. The retry repeated a record.',
    'The export was killed while writing data.',
  ]) {
    assert(shouldTraceFileOutput(goal), goal);
    assert.deepEqual(
      inferIntent(goal).cases.map((c) => c.id),
      ['file-output-positive', 'file-output-counterexample', 'file-output-neighbor'],
      goal,
    );
  }
  for (const goal of [
    '下载记录，重试登录后有一行日志重复了',
    '忽略导出，重启重试支付多收了一笔',
    '导出结果，发送重试多写一条消息',
    '导出样式改色，恢复后多一行',
  ]) {
    assert(!shouldTraceFileOutput(goal), goal);
  }
});
