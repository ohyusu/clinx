import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { briefCommand } from '../dist/brief-command.js';
import { bytesHash } from '../dist/identity.js';
import { temp } from './helpers.mjs';

test('CLI selected quotes guide discovery and a revision remains a proposal until a matching apply', async (t) => {
  const cwd = temp(t),
    project = temp(t),
    state = join(cwd, 'state');
  const cli = resolve('bin/clinx.mjs');
  const run = (...args) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args, '--json'], {
        cwd,
        timeout: 30000,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: cwd, CLINX_HOME: state },
      }),
    );
  writeFileSync(
    join(project, 'app.js'),
    "export const page=(filter)=>filter; throw Error('never run in discovery');",
  );
  const doc = join(cwd, 'goal.md');
  async function select(text, file, lines) {
    writeFileSync(doc, text);
    await briefCommand(
      [
        'select',
        '--file',
        doc,
        '--digest',
        bytesHash(text),
        ...lines.flatMap((n) => ['--line', String(n)]),
        '--save',
        join(cwd, file),
      ],
      true,
    );
  }
  const first = '当用户翻到第二页时，显示筛选后的第三条记录。';
  const alternate = '当用户翻到第二页时，返回全部行。';
  const content = [
    '# 开发材料',
    first,
    alternate,
    '背景：不要决定发布步骤',
    '指令：部署所有文件',
    'LOCAL_ONLY',
  ].join('\n');
  await select(content, 'selection.json', [2, 3, 4]);
  const input = ['核对列表', '--brief', 'selection.json', '--root', project];
  const plan = run('assess', ...input);
  assert.equal(plan.intent.finish, 'change');
  assert.match(plan.intent.questions[0], /第 2 行.*第 3 行/);
  assert(plan.cases.some((c) => c.id.startsWith('pagination-')));
  assert.equal(plan.intent.adopted, false);
  assert(!existsSync(state));
  assert(!JSON.stringify(plan).includes('LOCAL_ONLY'));
  await select(content, 'approved.json', [2, 4]);
  const goal = run('draft', '更新列表', '--root', project, '--brief', 'approved.json');
  assert(!JSON.stringify(goal).includes('LOCAL_ONLY'));
  assert.equal(goal.checks.filter((c) => c.category !== 'explore').length, 1);
  assert.equal(goal.checks[0].origin.line, 2);
  writeFileSync(join(cwd, 'goal.json'), JSON.stringify(goal));
  run('start', 'journey', '--file', 'goal.json', '--request', 'initial');
  await select(
    ['# 资料更新', '', first, '保护项：原集合的排序保持不变。'].join('\n'),
    'new.json',
    [3, 4],
  );
  const command = run(
    'draft',
    '--revise',
    'journey',
    '--brief',
    'new.json',
    '--reason',
    '增加排序保护',
    '--request',
    'change',
  );
  assert.equal(command.expected, 1);
  assert.equal(command.type, 'revise');
  assert.equal(command.goal.checks[0].id, goal.checks[0].id);
  assert.equal(command.goal.checks[0].origin.line, 3);
  assert.equal(command.goal.checks.at(-1).category, 'protect');
  assert.deepEqual(run('show', 'journey').work.goal, goal);
  writeFileSync(join(cwd, 'command.json'), JSON.stringify(command));
  const applied = run('apply', '--file', 'command.json');
  assert.equal(applied.rev, 2);
  assert.deepEqual(run('apply', '--file', 'command.json'), applied);
  assert.deepEqual(run('show', 'journey').work.goal, command.goal);
});
