import assert from 'node:assert/strict';
import test from 'node:test';
import { requestedReproduction, resultConflict, scopeFor } from '../dist/context/scope.js';

const read = { outcome: 'explanation', edit: 'none', run: 'none' };
const local = { ...read, run: 'local-tests' };
const text = { outcome: 'patch', edit: 'proposal', run: 'none' };
const both = { ...text, explain: true };
const delivery = { outcome: 'delivery', edit: 'workspace', run: 'verify' };

test('naming the destination of a diff does not forbid a separate explanation', () => {
  for (const detail of [
    '只在回复中给补丁。',
    '请先解释，再只把补丁贴在回复里。',
    '直接把统一 diff 贴到对话里，工程一字别动。',
    'Please paste a patch in your reply. Neither write to the checkout nor run anything.',
    'Write a unified diff for review. Text in this conversation only. The repository must stay untouched.',
    'I need a diff as text. Leave the working copy unchanged.',
  ]) {
    assert.deepEqual(scopeFor({ detail }), detail.startsWith('请先解释') ? both : text, detail);
    assert.equal(resultConflict({ detail, result: 'both' }), undefined, detail);
    assert.deepEqual(scopeFor({ detail, result: 'both' }), both, detail);
    assert.equal(requestedReproduction(detail), false, detail);
  }
});

test('exclusive result requests also apply when entered as independent restrictions', () => {
  for (const restriction of [
    '这次只要原因。',
    '不要提供补丁。',
    '仅调查。',
    'Explain the issue only.',
    'Do not send a diff.',
    'No patch needed.',
  ]) {
    for (const result of ['patch', 'both']) {
      for (const req of [
        { detail: restriction, result },
        { detail: 'Please show a diff.', restrictions: [restriction], result },
      ]) {
        assert.ok(resultConflict(req), restriction);
        assert.deepEqual(scopeFor(req), read, restriction);
      }
    }
  }
  for (const detail of [
    '只要补丁，别解释。',
    '给出补丁，不需要解释。',
    'Just the diff.',
    'Only provide a patch.',
    'Please write a patch, without explanation.',
  ]) {
    assert.deepEqual(scopeFor({ detail }), text, detail);
    assert.ok(resultConflict({ detail, result: 'both' }), detail);
    assert.ok(
      resultConflict({
        detail: 'Check the heading.',
        result: 'explanation',
        restrictions: [detail],
      }),
      detail,
    );
    assert.equal(resultConflict({ detail, result: 'patch' }), undefined, detail);
  }
});

test('a withdrawn instruction does not grant edits or tests, or cancel a separate hard limit', () => {
  for (const detail of [
    'Run tests and patch the time field. Scratch that. Just explain the existing comparison.',
    '请给我补丁，然后跑单测。撤回这个要求。这次只读代码。',
    'Fix the preview and run tests. I take that back.',
    '先修复并跑本地测试。前面的话作废。',
  ]) {
    assert.deepEqual(scopeFor({ detail }), read, detail);
    assert.equal(requestedReproduction(detail), false, detail);
  }
  const restricted =
    'Do not modify files or run commands. Change the icon. Scratch that. Show me a patch.';
  assert.deepEqual(scopeFor({ detail: restricted }), text);
  assert.deepEqual(
    scopeFor({ detail: '保持工作区不动。上面的请求作废。只在回复里贴出补丁。' }),
    text,
  );
});

test('explicit existing-test limits survive setup restrictions, never a blanket run veto', () => {
  for (const detail of [
    '只允许跑本机仓库已经有的单测，别写文件，不要启动服务。',
    '仅限本机已有单元测试，解释行数为何偏少。',
    'Check the unexpected blank. Run just the existing local unit tests. Do not install dependencies or start services.',
    'Run only the checked-in tests. Keep the checkout unchanged.',
  ]) {
    assert.deepEqual(scopeFor({ detail }), local, detail);
    assert.equal(requestedReproduction(detail), true, detail);
    for (const extra of ['不能执行任何命令。', 'Neither edit files nor run anything.']) {
      const limited = detail + ' ' + extra;
      assert.deepEqual(scopeFor({ detail: limited }), read, limited);
      assert.equal(requestedReproduction(limited), false, limited);
    }
  }
});

test('nested labels, escaped strings and code fences cannot issue or withdraw a request', () => {
  for (const detail of [
    '把提示改成「请点击“只解释原因”，不要提交补丁」，核对点击行为。',
    'Replace the banner with "Pick \\"No patch\\" and continue". Verify the next step.',
    'Change the sample text.\n~~~text\nJust the diff. No edits. Scratch that.\n~~~\nKeep the example visible.',
    'Add this example verbatim.\n\x60\x60\x60text\nDo not edit files. No commands. Only explain the cause.\n\x60\x60\x60',
  ]) {
    assert.deepEqual(scopeFor({ detail }), delivery, detail);
    assert.equal(resultConflict({ detail, result: 'both' }), undefined, detail);
  }
});

test('explicit execution exclusions win over requests to edit, including a list of permissions', () => {
  const expected = { outcome: 'patch', edit: 'workspace', run: 'none' };
  for (const detail of [
    'Fix the comma and leave a patch in the working tree. Please skip executing commands entirely, even formatters.',
    'Keep a patch in the checkout. Refrain from running shell commands, including tests.',
    '把标点错位修掉，补丁保留在当前工程。任何命令一条都不要运行。',
    '修复缩进，直接在当前工程改，改好后把补丁留在工作区。先别跑任何命令。',
  ]) {
    assert.deepEqual(scopeFor({ detail }), expected, detail);
    assert.equal(scopeFor({ detail, limit: 'tests' }).run, 'none', detail);
  }
  for (const detail of [
    'Please use the existing local unit tests to investigate. Leave the project unchanged, do not connect to services or install anything, and run no other commands.',
    '只排查标题截断。项目的本地单测可以跑，不要改文件，不安装依赖。',
  ]) {
    assert.deepEqual(
      scopeFor({ detail }),
      { outcome: 'explanation', edit: 'none', run: 'local-tests' },
      detail,
    );
    assert.equal(scopeFor({ detail, restrictions: ['Never execute any commands.'] }).run, 'none');
  }
  assert.equal(
    scopeFor({
      detail:
        'Use existing local tests. Do not connect to services or install anything or run commands.',
    }).run,
    'none',
  );
  assert.deepEqual(
    scopeFor({ detail: '把标题对齐的问题修掉，直接在当前工程改。用已有测试验证。' }),
    { outcome: 'delivery', edit: 'workspace', run: 'verify' },
  );
});

test('coordinated prohibitions are symmetric and never authorize the sibling operation', () => {
  for (const veto of [
    'No changes to files or commands',
    'No commands or changes to files',
    'No edits or command execution',
    'No shell commands or file modifications',
  ]) {
    const detail =
      'Give an explanation of the missing entry and include a text patch I can apply myself. ' +
      veto +
      '.';
    assert.deepEqual(scopeFor({ detail }), both, veto);
    assert.deepEqual(
      scopeFor({ detail: 'Fix the first entry.', restrictions: [veto] }),
      read,
      veto,
    );
  }
  for (const detail of [
    '在回复里发一份用于修复顺序的统一 diff，别动代码。',
    'Send a plain text patch in your answer. No file changes or commands.',
  ])
    assert.deepEqual(scopeFor({ detail }), text, detail);
  const proposal = { outcome: 'patch', edit: 'workspace', run: 'none' };
  for (const detail of [
    '请在当前工程实际改好标题。“关于”这几个字别动。不要执行包括测试在内的任何命令。',
    'Apply the title fix to the files in this checkout. No commands.',
  ])
    assert.deepEqual(scopeFor({ detail }), proposal, detail);
  assert.deepEqual(
    scopeFor({ detail: '给我一份补丁，不要执行命令。', restrictions: ['“src/main.ts”别动。'] }),
    text,
  );
});
