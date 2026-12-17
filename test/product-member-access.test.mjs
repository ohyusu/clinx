import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../web/product/member-access.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  reportDiagnostics: true,
});
assert.deepEqual(compiled.diagnostics, []);
const { memberAccessGuide } = await import(
  'data:text/javascript;base64,' + Buffer.from(compiled.outputText).toString('base64')
);
const identity = (role = 'contributor') => ({
  workspace: { id: 'team-one', name: 'Sample team' },
  member: { id: 'member-one', name: 'Sample member', role },
});

test('joining instructions use a clean team entry and keep credentials out of copied instructions', () => {
  const secret = 'f'.repeat(64);
  const guide = memberAccessGuide('https://team.example.test', {
    ...identity(),
    credential: secret,
    browserSession: { href: 'https://team.example.test/session?ticket=' + secret },
  });
  assert.equal(guide.entryUrl, 'https://team.example.test/app');
  assert.equal(guide.origin, 'https://team.example.test');
  assert.equal(guide.localOnly, false);
  assert.match(guide.copyText, /Sample team/);
  assert.match(guide.copyText, /Sample member/);
  assert.match(guide.copyText, /管理员单独提供/);
  assert.match(guide.copyText, /加入已有团队/);
  assert.match(guide.copyText, /团队协作/);
  assert.ok(!JSON.stringify(guide).includes(secret));
  assert.ok(!guide.copyText.includes('/session'));
  assert.ok(!guide.copyText.includes('#token'));
});

test('local addresses are never described as a way for another computer to join', () => {
  for (const origin of ['http://127.0.0.1:4317', 'http://localhost:4317', 'https://[::1]']) {
    const guide = memberAccessGuide(origin, identity());
    assert.equal(guide.localOnly, true);
    assert.match(guide.copyText, /只能在运行该团队服务的电脑上打开/);
    assert.match(guide.copyText, /其他电脑加入前/);
    assert.match(guide.copyText, /已部署、可访问的团队 HTTPS 地址/);
  }
});

test('instructions explain current role actions and credential reset or revocation', () => {
  const viewer = memberAccessGuide('https://team.example.test', identity('viewer'));
  const reviewer = memberAccessGuide('https://team.example.test', identity('reviewer'));
  const contributor = memberAccessGuide('https://team.example.test', identity('contributor'));
  const maintainer = memberAccessGuide('https://team.example.test', identity('maintainer'));
  assert.match(viewer.permissions, /不能创建、修改或提交审阅结论/);
  assert.match(reviewer.permissions, /记录审阅结论/);
  assert.ok(!reviewer.nextSteps.includes('创建'));
  assert.match(contributor.permissions, /自己负责需求/);
  assert.match(contributor.nextSteps, /创建第一项需求/);
  assert.match(maintainer.permissions, /管理团队设置、成员、项目与资料/);
  for (const guide of [viewer, reviewer, contributor, maintainer]) {
    assert.match(guide.credentialLifetime, /没有自动到期时间/);
    assert.match(guide.credentialLifetime, /重置.*撤销.*立即失效/);
    assert.match(guide.credentialLifetime, /当前团队权限/);
  }
});

test('joining instructions reject credential-bearing or unrelated URLs', () => {
  for (const origin of [
    'https://user:secret@team.example.test',
    'https://team.example.test/session?ticket=secret',
    'https://team.example.test/#token=secret',
    'https://team.example.test/unrelated',
    'http://team.example.test',
    'file:///team',
    ' https://team.example.test',
  ])
    assert.throws(() => memberAccessGuide(origin, identity()));
  for (const role of ['owner', '__proto__'])
    assert.throws(() => memberAccessGuide('https://team.example.test', identity(role)));
});
