import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, put, json, fixture } from './helpers.mjs';
const empty = () => mkdtemp(join(tmpdir(), 'clinx-inspect-'));

test('inspect offers bounded uninspected child hints without following links or reading child code', async () => {
  const dir = await empty();
  await json(join(dir, 'service/package.json'), { scripts: { test: 'do-not-read-or-run' } });
  await put(join(dir, 'viewer/README.md'), 'do-not-read-child');
  await put(join(dir, '.hidden/secret'), 'secret');
  await put(join(dir, 'node_modules/dependency'), 'dependency');
  await symlink('service', join(dir, 'linked'));
  const result = cli(dir, 'inspect');
  assert.deepEqual(result.out.locations, [
    { path: 'service', inspected: false },
    { path: 'viewer', inspected: false },
  ]);
  assert.deepEqual(result.out.candidates, []);
  assert.equal(result.out.locationsTruncated, false);
  assert.doesNotMatch(JSON.stringify(result.out), /do-not-read|secret|linked/);
  for (let i = 0; i < 40; i++) await put(join(dir, `project-${i}/README.md`), 'entry');
  const bounded = cli(dir, 'inspect');
  assert.equal(bounded.out.locations.length, 32);
  assert.equal(bounded.out.locationsTruncated, true);
});

test('inspect discovers local Git candidates and real commands without connecting or executing them', async () => {
  const dir = await empty();
  await put(join(dir, 'console/.git/HEAD'), 'ref: refs/heads/main\n');
  await json(join(dir, 'console/package.json'), { scripts: { dev: 'touch should-not-run' } });
  await put(join(dir, 'services/backend/.git'), 'gitdir: /not/read/by/inspection');
  await put(join(dir, 'services/backend/pom.xml'), '<project/>');
  await put(join(dir, 'services/backend/nested/.git/HEAD'), 'not traversed');
  await put(
    join(dir, 'services/backend/nested/package.json'),
    '{"scripts":{"test":"not discovered"}}',
  );
  await put(join(dir, 'unknown/README.md'), 'not a declared repository');
  await put(join(dir, 'node_modules/ignored/.git/HEAD'), 'ignored');
  const outside = await empty();
  await put(join(outside, '.git/HEAD'), 'outside');
  await json(join(outside, 'package.json'), { scripts: { test: 'outside' } });
  await symlink(outside, join(dir, 'external'));
  const before = await readdir(dir);
  const result = cli(dir, 'inspect');
  assert.equal(result.status, 0);
  assert.equal(result.out.configured, false);
  assert.equal(result.out.executed, false);
  const discovered = result.out.sources.filter((source) => source.origin === 'discovered');
  assert.deepEqual(
    discovered.map((source) => source.location),
    ['console', 'services/backend'],
  );
  assert.deepEqual(
    discovered.map((source) => source.gitMarker),
    ['directory', 'file'],
  );
  assert.equal(
    result.out.candidates.filter((candidate) => candidate.source === discovered[0].id).length,
    1,
  );
  assert.equal(
    result.out.candidates.filter((candidate) => candidate.source === discovered[1].id).length,
    3,
  );
  assert.ok(
    result.out.candidates.every(
      (candidate) =>
        candidate.readiness === 'not-checked' && candidate.sideEffects === 'unreviewed',
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(result.out),
    /not\/read\/by|should-not-run|not discovered|external\/package/,
  );
  assert.deepEqual(await readdir(dir), before);
  assert.deepEqual(
    cli(dir, 'inspect').out.sources.map((source) => source.id),
    result.out.sources.map((source) => source.id),
  );
});

test('inspect empty project without initialization or mutation', async () => {
  const dir = await empty();
  const r = cli(dir, 'inspect');
  assert.equal(r.status, 0);
  assert.equal(r.out.configured, false);
  assert.equal(r.out.executed, false);
  assert.deepEqual(r.out.candidates, []);
  assert.deepEqual(await readdir(dir), []);
  assert.equal(cli(dir, 'inspect', '--run').status, 3);
  assert.equal(cli(dir, 'inspect', 'unexpected').status, 3);
});
test('inspect locates existing guidance and Skill roots even without standard command manifests', async (t) => {
  const dir = await empty();
  const outside = await empty();
  t.after(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  await put(join(dir, 'AGENTS.md'), 'Read the existing project catalog');
  await put(join(dir, 'AGENTS.group.md'), 'TEAM_GUIDANCE_BODY');
  await put(join(dir, 'docs/README.md'), 'DOC_INDEX_BODY');
  await put(
    join(dir, '.claude-plugin/marketplace.json'),
    '{"plugins":[{"source":"CATALOG_BODY_ONLY"}]}',
  );
  await put(join(outside, 'marketplace.json'), 'OUTSIDE_CATALOG_BODY');
  await symlink(outside, join(dir, '.cursor-plugin'));
  await put(join(dir, 'skills/runtime/SKILL.md'), 'SKILL_BODY_NOT_DISCOVERED');
  await put(join(dir, '.agents/skills/checks/SKILL.md'), 'SECOND_SKILL_BODY');
  await put(join(outside, 'SKILL.md'), 'OUTSIDE_BODY');
  await symlink(outside, join(dir, '.claude'));
  await put(join(dir, '.github/skills'), 'Not a directory');
  await put(join(dir, 'AGENTS.local.md'), 'PRIVATE_LOCAL_GUIDANCE_BODY');
  const before = await readdir(dir);
  const result = cli(dir, 'inspect');
  assert.equal(result.status, 0);
  assert.equal(result.out.executed, false);
  assert.equal(result.out.candidates.length, 0);
  const source = result.out.sources[0];
  assert.deepEqual(source.skillDirectories, ['.agents/skills', 'skills']);
  assert.deepEqual(
    source.index.map((item) => item.path),
    ['AGENTS.md', 'AGENTS.group.md', 'docs/README.md', '.claude-plugin/marketplace.json'],
  );
  assert.deepEqual(
    source.diagnostics.map((item) => item.path),
    ['.cursor-plugin/marketplace.json', '.claude/skills', '.github/skills'],
  );
  assert.doesNotMatch(
    JSON.stringify(result.out),
    /TEAM_GUIDANCE_BODY|DOC_INDEX_BODY|CATALOG_BODY|SKILL_BODY|OUTSIDE_BODY|PRIVATE_LOCAL|skills\/runtime|skills\/checks/,
  );
  assert.deepEqual(await readdir(dir), before);
});
test('inspect scripts is inert, excludes bodies and includes real discovery origins', async () => {
  const dir = await empty();
  await json(join(dir, 'package.json'), {
    scripts: {
      test: 'touch should-not-exist',
      pretest: 'echo do-not-leak-script-body',
      dev: 'node server.mjs',
    },
    packageManager: 'pnpm@10.0.0',
  });
  await put(join(dir, 'AGENTS.md'), 'Project instructions');
  await put(join(dir, '.env'), 'do-not-read-env');
  const before = await readdir(dir);
  const r = cli(dir, 'inspect');
  assert.equal(r.status, 0);
  assert.deepEqual(r.out.candidates.find((c) => c.purpose === 'test').command, [
    'pnpm',
    'run',
    'test',
  ]);
  assert.equal(r.out.candidates[0].readiness, 'not-checked');
  assert.equal(r.out.candidates[0].sideEffects, 'unreviewed');
  assert.ok(r.out.sources[0].index.find((i) => i.path === 'AGENTS.md').sha256);
  assert.doesNotMatch(
    JSON.stringify(r.out),
    /do-not-leak-script-body|do-not-read-env|should-not-exist/,
  );
  assert.deepEqual(await readdir(dir), before);
});
test('inspect lock conflicts and unknown managers without inventing an executable choice', async () => {
  for (const mode of ['conflict', 'unknown']) {
    const dir = await empty();
    await json(join(dir, 'package.json'), {
      scripts: { test: 'anything' },
      ...(mode === 'unknown' ? { packageManager: 'unknown@1' } : {}),
    });
    if (mode === 'conflict') {
      await put(join(dir, 'yarn.lock'), '');
      await put(join(dir, 'package-lock.json'), '{}');
    }
    const r = cli(dir, 'inspect');
    assert.deepEqual(r.out.candidates, []);
    assert.ok(r.out.sources[0].diagnostics.length > 0);
  }
});
test('inspect recognizes a publishable npm lock without inventing a manager or executing it', async () => {
  const dir = await empty();
  await json(join(dir, 'package.json'), { scripts: { test: 'do-not-run' } });
  await put(join(dir, 'npm-shrinkwrap.json'), '{}');
  await put(join(dir, 'package-lock.json'), '{}');
  const result = cli(dir, 'inspect');
  assert.equal(result.status, 0, result.err);
  assert.deepEqual(result.out.candidates[0].command, ['npm', 'run', 'test']);
  assert.deepEqual(result.out.sources[0].diagnostics, []);
  await put(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9');
  const conflict = cli(dir, 'inspect');
  assert.deepEqual(conflict.out.candidates, []);
  assert.ok(conflict.out.sources[0].diagnostics.some((item) => /Conflicting/.test(item.reason)));
});
test('Python discovery uses parsed project tool declarations and existing environment hints without executing', async () => {
  const dir = await empty();
  await put(
    join(dir, 'pyproject.toml'),
    [
      '[project]',
      'name = "actual-python"',
      'requires-python = ">=3.12"',
      '[tool.pytest.ini_options]',
      'testpaths = ["tests"]',
      '[tool.ruff.lint]',
      'select = ["E"]',
      '[tool.pyright]',
      'include = ["src"]',
      '[tool.uv.workspace]',
      'members = ["packages/*"]',
    ].join('\n'),
  );
  await put(join(dir, 'uv.lock'), 'opaque lock metadata');
  await put(join(dir, 'Makefile'), 'test:\n\t touch should-not-run\n');
  await put(join(dir, 'tests/test_something.py'), 'raise RuntimeError("must not execute")');
  const before = await readdir(dir);
  const result = cli(dir, 'inspect');
  assert.equal(result.status, 0);
  assert.deepEqual(
    result.out.candidates.map((c) => c.command),
    [
      ['uv', 'run', '--no-sync', 'pytest'],
      ['uv', 'run', '--no-sync', 'ruff', 'check', '.'],
      ['uv', 'run', '--no-sync', 'pyright'],
    ],
  );
  assert.deepEqual(
    result.out.candidates.map((c) => c.origin.key),
    ['tool.pytest.ini_options', 'tool.ruff', 'tool.pyright'],
  );
  assert.ok(result.out.sources[0].index.some((item) => item.path === 'Makefile'));
  assert.ok(
    result.out.candidates.every(
      (c) => c.readiness === 'not-checked' && c.sideEffects === 'unreviewed',
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(result.out),
    /must not execute|should-not-run|opaque lock metadata/,
  );
  assert.deepEqual(await readdir(dir), before);
  await put(join(dir, 'poetry.lock'), 'conflicting lock');
  const conflict = cli(dir, 'inspect');
  assert.deepEqual(conflict.out.candidates, []);
  assert.ok(
    conflict.out.sources[0].diagnostics.some((item) => /Conflicting Python/.test(item.reason)),
  );
});

test('Python discovery distinguishes true tool declarations from literal text, malformed data and absent tools', async () => {
  const dir = await empty();
  await put(join(dir, 'pyproject.toml'), "description = '''\n[tool.pytest]\n[tool.ruff]\n'''\n");
  assert.deepEqual(cli(dir, 'inspect').out.candidates, []);
  await put(join(dir, 'pyproject.toml'), '[tool.pytest]\nminversion="9.0"\n');
  let result = cli(dir, 'inspect');
  assert.deepEqual(result.out.candidates[0].command, ['python', '-m', 'pytest']);
  await put(join(dir, 'pytest.ini'), '');
  result = cli(dir, 'inspect');
  assert.equal(result.out.candidates[0].origin.path, 'pytest.ini');
  await put(join(dir, 'pytest.toml'), 'a=[1 #private-content-marker');
  result = cli(dir, 'inspect');
  assert.deepEqual(result.out.candidates, []);
  assert.ok(result.out.sources[0].diagnostics.some((item) => item.path === 'pytest.toml'));
  assert.doesNotMatch(JSON.stringify(result.out), /private-content-marker/);
  const broken = await empty();
  await put(join(broken, 'pyproject.toml'), 'a=' + '['.repeat(150) + '1' + ']'.repeat(150));
  result = cli(broken, 'inspect');
  assert.deepEqual(result.out.candidates, []);
  assert.ok(result.out.sources[0].diagnostics.some((item) => item.path === 'pyproject.toml'));
  const linked = await empty();
  await symlink(join(dir, 'pyproject.toml'), join(linked, 'pyproject.toml'));
  await put(join(linked, 'pytest.ini'), '');
  result = cli(linked, 'inspect');
  assert.deepEqual(result.out.candidates, []);
  assert.ok(result.out.sources[0].diagnostics.some((item) => /Symlink/.test(item.reason)));
});

test('inspect lockfile convention and Maven wrapper without executing either', async () => {
  const dir = await empty();
  await json(join(dir, 'package.json'), { scripts: { build: 'false' } });
  await put(join(dir, 'yarn.lock'), '');
  await put(join(dir, 'pom.xml'), '<project/>');
  await put(join(dir, 'mvnw'), 'exit 1');
  const r = cli(dir, 'inspect');
  assert.ok(r.out.candidates.some((c) => c.command.join(' ') === 'yarn run build'));
  assert.ok(r.out.candidates.some((c) => c.command.join(' ') === './mvnw test'));
  assert.ok(r.out.candidates.every((c) => c.readiness === 'not-checked'));
});
test('inspect malformed, unsafe and oversized inputs as diagnostics, not successful parsing', async () => {
  for (const [name, content] of [
    ['package.json', '{broken'],
    ['README.md', 'x'.repeat(262145)],
  ]) {
    const dir = await empty();
    await put(join(dir, name), content);
    const r = cli(dir, 'inspect');
    assert.ok(r.out.sources[0].diagnostics.some((d) => d.path === name));
    assert.deepEqual(r.out.candidates, []);
  }
  const dir = await empty();
  const outside = await empty();
  await put(join(outside, 'private'), 'do-not-read-outside');
  await symlink(join(outside, 'private'), join(dir, 'README.md'));
  const r = cli(dir, 'inspect');
  assert.ok(r.out.sources[0].diagnostics.some((d) => /Symlink/.test(d.reason)));
  assert.doesNotMatch(JSON.stringify(r.out), /do-not-read-outside/);
});
test('inspect declared sources and checks, not undeclared nested projects', async () => {
  const sibling = await empty();
  await put(join(sibling, 'pom.xml'), '<project/>');
  const dir = await fixture((c) =>
    c.sources.push({ id: 'java', path: sibling, inputs: ['pom.xml'] }),
  );
  await json(join(dir, 'nested/package.json'), { scripts: { test: 'false' } });
  const r = cli(dir, 'inspect');
  assert.equal(r.out.configured, true);
  assert.equal(r.out.sources.length, 2);
  assert.ok(r.out.candidates.some((c) => c.source === 'java' && c.command[0] === 'mvn'));
  assert.ok(r.out.candidates.some((c) => c.origin.key === 'checks.unit'));
  assert.ok(r.out.candidates.every((c) => !c.cwd.includes('nested')));
});
test('inspect retains coordination entrypoints without connecting or inspecting its commands', async (t) => {
  const dir = await fixture((c) => {
    c.sources = [{ id: 'service', path: 'service', inputs: ['src'] }];
    c.checks = [];
    c.context = [
      { path: 'docs/README.md', description: 'Excluded guide', when: ['always'], use: 'exclude' },
    ];
  });
  const outside = await empty();
  t.after(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(dir, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });
  await put(join(dir, 'service/src/input.txt'), 'existing service');
  await put(join(dir, 'service/AGENTS.md'), 'SERVICE_GUIDE_BODY');
  await put(join(dir, 'AGENTS.group.md'), 'COORDINATION_GUIDE_BODY');
  await put(join(dir, 'docs/README.md'), 'EXCLUDED_GUIDE_BODY');
  await put(join(dir, '.claude-plugin/marketplace.json'), 'CATALOG_BODY');
  await put(join(dir, 'skills/delivery/SKILL.md'), 'SKILL_BODY');
  await put(join(outside, 'skills/foreign/SKILL.md'), 'OUTSIDE_BODY');
  await symlink(outside, join(dir, '.claude'));
  await json(join(dir, 'package.json'), { scripts: { test: 'touch should-not-run' } });
  const result = cli(dir, 'inspect');
  assert.equal(result.status, 0);
  assert.equal(result.out.executed, false);
  assert.deepEqual(
    result.out.sources.map((source) => source.id),
    ['service'],
  );
  assert.deepEqual(result.out.candidates, []);
  assert.deepEqual(result.out.coordination.index, [
    { path: 'AGENTS.group.md' },
    { path: '.claude-plugin/marketplace.json' },
  ]);
  assert.deepEqual(result.out.coordination.skillDirectories, ['skills']);
  assert.deepEqual(
    result.out.coordination.diagnostics.map((issue) => issue.path),
    ['.claude/skills'],
  );
  assert.doesNotMatch(
    JSON.stringify(result.out),
    /_BODY|docs\/README.md|should-not-run|skills\/delivery/,
  );
  assert.equal((await readdir(dir)).includes('should-not-run'), false);
});

test('inspect invalid clinx configuration fails instead of treating it as an unconfigured project', async () => {
  const dir = await empty();
  await json(join(dir, 'clinx.config.json'), { version: 99 });
  assert.equal(cli(dir, 'inspect').status, 3);
});

test('inspect isolates unusable check directories without discarding valid navigation or executing', async () => {
  for (const cwd of ['missing', '../outside', 'src/input.txt', 'linked']) {
    const dir = await fixture((c) => {
      c.checks.push({ ...c.checks[0], id: 'available', cwd: '.' });
      c.checks[0].cwd = cwd;
    });
    if (cwd === 'linked') await symlink('src', join(dir, cwd));
    const before = await readdir(dir);
    const result = cli(dir, 'inspect');
    assert.equal(result.status, 0, result.err);
    assert.equal(result.out.executed, false);
    assert.ok(result.out.candidates.some((c) => c.origin.key === 'checks.available'));
    assert.ok(!result.out.candidates.some((c) => c.origin.key === 'checks.unit'));
    assert.ok(result.out.sources[0].diagnostics.some((d) => d.path === cwd));
    assert.deepEqual(await readdir(dir), before);
  }
});

test('native inventory discovery reads bounded Gradle and Xcode metadata without executing configuration or inventing tests', async () => {
  const dir = await empty();
  await put(join(dir, 'settings.gradle.kts'), 'PRIVATE_BUILD_BODY; executeSomething()');
  await put(join(dir, 'build.gradle'), 'PRIVATE_PLUGIN_CONFIGURATION');
  await put(join(dir, 'gradlew'), '#!/bin/sh\ntouch SHOULD_NOT_EXIST\n');
  await put(join(dir, 'gradle.properties'), 'PRIVATE_CREDENTIAL');
  await put(join(dir, 'Reader app.xcodeproj/project.pbxproj'), 'PRIVATE_PROJECT_BODY');
  await put(join(dir, 'Reader app.xcworkspace/contents.xcworkspacedata'), 'PRIVATE_WORKSPACE_BODY');
  await put(join(dir, 'nested/build.gradle'), 'NESTED_PRIVATE_BODY');
  const before = await readdir(dir),
    result = cli(dir, 'inspect');
  assert.equal(result.status, 0, result.err);
  const commands = result.out.candidates.map((c) => c.command);
  assert.ok(
    commands.some((a) => JSON.stringify(a) === JSON.stringify(['./gradlew', 'tasks', '--all'])),
  );
  assert.ok(
    commands.some(
      (a) =>
        JSON.stringify(a) ===
        JSON.stringify(['xcodebuild', '-list', '-project', './Reader app.xcodeproj']),
    ),
  );
  assert.ok(
    commands.some(
      (a) =>
        JSON.stringify(a) ===
        JSON.stringify(['xcodebuild', '-list', '-workspace', './Reader app.xcworkspace']),
    ),
  );
  assert.equal(commands.length, 3);
  assert.ok(
    result.out.candidates.every(
      (c) =>
        c.purpose === 'other' && c.readiness === 'not-checked' && c.sideEffects === 'unreviewed',
    ),
  );
  assert.equal(result.out.sources[0].index.length, 4);
  assert.doesNotMatch(JSON.stringify(result.out), /PRIVATE_|SHOULD_NOT_EXIST/);
  assert.deepEqual(await readdir(dir), before);
  assert.ok(!result.out.locations.some((x) => x.path.endsWith('.xcodeproj')));
  assert.ok(result.out.locations.some((x) => x.path === 'nested' && x.inspected === false));
});

test('native discovery keeps missing, linked and oversized metadata as gaps and does not switch away from unsafe wrappers', async () => {
  const dir = await empty();
  await put(join(dir, 'build.gradle.kts'), 'plugins {}');
  await put(join(dir, 'outside-wrapper'), 'do not execute');
  await symlink('outside-wrapper', join(dir, 'gradlew'));
  await put(join(dir, 'Valid.xcodeproj/project.pbxproj'), 'original');
  await symlink('Valid.xcodeproj', join(dir, 'Linked.xcodeproj'));
  await put(join(dir, 'Missing.xcodeproj/README.md'), 'no metadata');
  await put(join(dir, 'Huge.xcodeproj/project.pbxproj'), 'x'.repeat(256 * 1024 + 1));
  await put(join(dir, 'LinkedFile.xcodeproj/README.md'), 'entry');
  await symlink(
    '../Valid.xcodeproj/project.pbxproj',
    join(dir, 'LinkedFile.xcodeproj/project.pbxproj'),
  );
  const result = cli(dir, 'inspect');
  assert.equal(result.status, 0);
  assert.equal(result.out.candidates.length, 1);
  assert.equal(result.out.candidates[0].command.at(-1), './Valid.xcodeproj');
  assert.equal(result.out.sources[0].diagnostics.length, 5);
});

test('native metadata discovery preserves literal arguments, global Gradle convention and per-root limits', async () => {
  const dir = await empty();
  await put(join(dir, 'build.gradle'), '');
  const name = '-Example $(never).xcodeproj';
  await put(join(dir, name, 'project.pbxproj'), 'original');
  const result = cli(dir, 'inspect');
  assert.deepEqual(
    result.out.candidates.find((c) => c.origin.key === 'gradle:task-inventory').command,
    ['gradle', 'tasks', '--all'],
  );
  assert.deepEqual(
    result.out.candidates.find((c) => c.origin.key === 'xcode:project-inventory').command,
    ['xcodebuild', '-list', '-project', './' + name],
  );
  for (let i = 0; i < 20; i++)
    await put(join(dir, `Bundle-${i}.xcodeproj/project.pbxproj`), 'original');
  const bounded = cli(dir, 'inspect');
  assert.equal(bounded.out.candidates.filter((c) => c.command[0] === 'xcodebuild').length, 16);
  assert.ok(bounded.out.sources[0].diagnostics.some((d) => /16 bundle/.test(d.reason)));
});

test('configured native source discovery stays within explicit roots and manifests changes affect recorded hashes', async () => {
  const native = await empty();
  await put(join(native, 'build.gradle.kts'), 'original');
  const root = await fixture((c) =>
    c.sources.push({ id: 'native', path: native, inputs: ['build.gradle.kts'] }),
  );
  await put(join(root, 'unselected/Hidden.xcodeproj/project.pbxproj'), 'hidden');
  const first = cli(root, 'inspect');
  assert.equal(first.status, 0);
  const source = first.out.sources.find((s) => s.id === 'native');
  assert.ok(
    first.out.candidates.some(
      (c) => c.source === 'native' && c.origin.key === 'gradle:task-inventory',
    ),
  );
  await put(join(native, 'build.gradle.kts'), 'changed');
  const second = cli(root, 'inspect');
  assert.notEqual(
    source.index[0].sha256,
    second.out.sources.find((s) => s.id === 'native').index[0].sha256,
  );
  assert.ok(!second.out.candidates.some((c) => c.command.join(' ').includes('Hidden')));
});
