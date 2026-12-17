import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { canonical, readBounded, sha256 } from '../dist/files.js';
import { parseTask } from '../dist/schema.js';
import { taskBinding, context } from '../dist/task.js';
import { openWorkspace, fingerprintSources } from '../dist/workspace.js';
import { reviewWorkItems } from '../dist/work-items.js';
import {
  contextPolicySource,
  isContextExcluded,
  resolveContextPolicy,
} from '../dist/context-policy.js';
import { contract, fixture, json, put } from './helpers.mjs';

const ref = (path, extra = {}) => ({ path, why: 'Original supplied material', ...extra });
async function setup(t, editConfig, editTask) {
  const root = await fixture(editConfig);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const task = parseTask({ ...contract(), ...(editTask || {}) });
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const workspace = await openWorkspace(root);
  return { root: workspace.root, task, workspace };
}
async function legacyBinding(workspace, task) {
  const references = [];
  for (const reference of task.context)
    references.push({
      ...reference,
      digest: sha256(await readBounded(join(workspace.root, reference.path))),
    });
  return sha256(canonical({ task, references }));
}

test('unannotated task and shared references retain the exact legacy binding and object shape', async (t) => {
  const { root, task, workspace } = await setup(
    t,
    (cfg) => {
      cfg.context = [{ path: 'reference.md', description: 'Shared context', when: ['always'] }];
    },
    { context: [ref('requirement.md')] },
  );
  await put(join(root, 'requirement.md'), 'An original requirement');
  await put(join(root, 'reference.md'), 'Existing supporting context');
  const policy = await resolveContextPolicy(workspace, task);
  assert.equal(policy.enabled, false);
  assert.equal(Object.hasOwn(task.context[0], 'role'), false);
  assert.equal(Object.hasOwn(task.context[0], 'use'), false);
  assert.equal(await taskBinding(workspace, task), await legacyBinding(workspace, task));
  await put(join(root, 'reference.md'), 'Updated shared reference retains old binding behavior');
  assert.equal(await taskBinding(workspace, task), await legacyBinding(workspace, task));
});

test('unselected offline projects and their annotations do not activate or resolve unrelated policy', async (t) => {
  const { root, task, workspace } = await setup(
    t,
    (cfg) => {
      cfg.sources.push({ id: 'offline', path: 'missing-project', inputs: ['src'] });
      cfg.context = [
        {
          source: 'offline',
          path: 'old.md',
          description: 'Unrelated',
          when: ['always'],
          use: 'exclude',
          role: 'derived',
        },
      ];
    },
    { sources: ['main'], context: [ref('requirement.md')] },
  );
  await put(join(root, 'requirement.md'), 'An original requirement');
  const policy = await resolveContextPolicy(workspace, task);
  assert.equal(policy.enabled, false);
  assert.deepEqual(policy.workspaceContext, []);
  assert.equal(await taskBinding(workspace, task), await legacyBinding(workspace, task));
  assert.equal((await fingerprintSources(workspace, task)).length, 1);
});

test('an annotated include binds task and applicable shared bytes without promoting a role to permission', async (t) => {
  const { root, task, workspace } = await setup(
    t,
    (cfg) => {
      cfg.context = [
        { path: 'shared.md', description: 'Known project reference', when: ['always'] },
      ];
    },
    { context: [ref('requirement.md', { role: 'requirement' })] },
  );
  await put(join(root, 'requirement.md'), 'An original requirement');
  await put(join(root, 'shared.md'), 'Applicable supporting facts');
  const policy = await resolveContextPolicy(workspace, task),
    before = await taskBinding(workspace, task);
  assert.equal(policy.enabled, true);
  assert.equal(policy.taskContext[0].role, 'requirement');
  assert.equal(policy.workspaceContext.length, 1);
  assert.notEqual(before, await legacyBinding(workspace, task));
  await put(join(root, 'shared.md'), 'Changed supporting facts');
  assert.notEqual(await taskBinding(workspace, task), before);
  assert.equal(task.mode, 'implementation');
  assert.deepEqual(task.authority, []);
});

test('exclusion wins across task and shared spellings of the same document without reading it', async (t) => {
  const { root, task, workspace } = await setup(
    t,
    (cfg) => {
      cfg.context = [
        {
          source: 'main',
          path: 'material.md',
          description: 'Shared copy',
          when: ['always'],
          role: 'reference',
          use: 'include',
        },
      ];
    },
    {
      context: [
        ref('material.md', { role: 'requirement', use: 'include' }),
        ref('material.md', { source: 'main', role: 'derived', use: 'exclude' }),
      ],
    },
  );
  await put(join(root, 'material.md'), 'Excluded body must never be read');
  const policy = await resolveContextPolicy(workspace, task);
  assert.equal(policy.enabled, true);
  assert.equal(policy.taskContext.length, 0);
  assert.equal(policy.workspaceContext.length, 0);
  assert.equal(isContextExcluded(policy, join(root, 'x', '..', 'material.md')), true);
  const before = await taskBinding(workspace, task);
  await fs.unlink(join(root, 'material.md'));
  assert.equal(
    await taskBinding(workspace, task),
    before,
    'Excluded bytes and absence do not affect the binding',
  );
});

test('shared directory exclusion filters task includes, source fingerprints and work-item capture without opening excluded bytes', async (t) => {
  const { root, task, workspace } = await setup(
    t,
    (cfg) => {
      cfg.context = [
        {
          path: 'src/private',
          description: 'Explicitly excluded historical material',
          when: ['always'],
          use: 'exclude',
        },
      ];
      cfg.checks[0].command = [
        process.execPath,
        '-e',
        'require("fs").writeFileSync("executed-marker", "unexpected")',
      ];
    },
    {
      context: [ref('src/private/old.md', { role: 'requirement', use: 'include' })],
      workItems: [
        {
          id: 'consumer',
          title: 'Consumer behavior',
          outcome: 'Confirm saved preferences',
          sources: ['main'],
          dependsOn: [],
        },
      ],
    },
  );
  const excluded = join(root, 'src/private/old.md');
  await put(excluded, 'This body is excluded');
  const originalOpen = fs.open;
  let excludedOpenAttempts = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === excluded) {
      excludedOpenAttempts += 1;
      throw new Error('Excluded body was opened');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const policy = await resolveContextPolicy(workspace, task);
    assert.equal(policy.taskContext.length, 0);
    assert.equal(policy.workspaceContext.length, 0);
    assert.equal(isContextExcluded(policy, excluded), true);
    const before = await fingerprintSources(workspace, task);
    const bound = await taskBinding(workspace, task);
    const read = await context(workspace, 'change');
    assert.deepEqual(read.index, []);
    assert.equal(read.taskDigest, bound);
    const items = await reviewWorkItems(root, 'change');
    assert.equal(items.executed, false);
    assert.equal(items.items[0].basis.sources[0].digest, before[0].digest);
    await put(excluded, 'Changed excluded body');
    assert.equal((await fingerprintSources(workspace, task))[0].digest, before[0].digest);
    assert.equal(await taskBinding(workspace, task), bound);
    assert.equal(excludedOpenAttempts, 0);
    await assert.rejects(fs.stat(join(root, 'executed-marker')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});

test('context exclusions follow filesystem case semantics in both directions', async (t) => {
  const { root, workspace, task } = await setup(t);
  const lower = 'src/input.txt',
    upper = 'src/INPUT.txt';
  await put(join(root, upper), 'Second spelling');
  const alias = (await fs.stat(join(root, upper))).ino === (await fs.stat(join(root, lower))).ino;
  for (const [exclude, include] of [
    [lower, upper],
    [upper, lower],
  ]) {
    const selected = parseTask({
      ...task,
      context: [ref(exclude, { source: 'main', use: 'exclude' }), ref(include)],
    });
    const policy = await resolveContextPolicy(workspace, selected);
    assert.equal(policy.taskContext.length, alias ? 0 : 1);
    assert.equal(isContextExcluded(policy, join(root, include)), alias);
    const source = { ...workspace.config.sources[0], inputs: [include] };
    if (alias)
      assert.throws(() => contextPolicySource(policy, root, source), /explicit source input/);
    else assert.deepEqual(contextPolicySource(policy, root, source).exclude, [exclude]);
  }
});

test('directory exclusions cover aliases of the input prefix during source traversal', async (t) => {
  const { root, workspace, task } = await setup(
    t,
    (config) => {
      config.sources[0].inputs = ['SRC'];
    },
    { context: [ref('src/PRIVATE', { use: 'exclude' })] },
  );
  await put(join(root, 'SRC/visible.txt'), 'Visible');
  const file = join(root, 'SRC/private/excluded.txt');
  await put(file, 'Another spelling');
  await put(join(root, 'src/PRIVATE/excluded.txt'), 'Excluded');
  const alias =
    (await fs.stat(file)).ino === (await fs.stat(join(root, 'src/PRIVATE/excluded.txt'))).ino;
  const policy = await resolveContextPolicy(workspace, task);
  assert.equal(isContextExcluded(policy, join(root, 'SRC/private/missing.txt')), alias);
  const before = await fingerprintSources(workspace, task);
  await put(file, 'Changed');
  const after = await fingerprintSources(workspace, task);
  assert.equal(before[0].digest === after[0].digest, alias);
});

test('missing exclusions remain effective while unreadable included material stays a real gap', async (t) => {
  const { root, task, workspace } = await setup(t, undefined, {
    context: [ref('missing/old.md', { use: 'exclude' })],
  });
  const policy = await resolveContextPolicy(workspace, task);
  assert.equal(isContextExcluded(policy, join(root, 'missing/old.md')), true);
  assert.equal(isContextExcluded(policy, join(root, 'missing/old.md/child.png')), true);
  await taskBinding(workspace, task);
  await assert.rejects(
    taskBinding(
      workspace,
      parseTask({ ...task, context: [ref('missing/required.md', { role: 'requirement' })] }),
    ),
    /ENOENT/,
  );
  assert.throws(() => isContextExcluded(policy, 'relative.md'), /absolute path/);
});

test('symlinks, hard-link aliases and source aliases reject governance rather than pretending exclusion succeeded', async (t) => {
  const { root, task, workspace } = await setup(t, undefined, {
    context: [ref('excluded.md', { use: 'exclude' })],
  });
  await fs.symlink('src/input.txt', join(root, 'excluded.md'));
  await assert.rejects(resolveContextPolicy(workspace, task), /Symlink paths are not supported/);
  await fs.unlink(join(root, 'excluded.md'));
  await fs.link(join(root, 'src/input.txt'), join(root, 'excluded.md'));
  await assert.rejects(
    resolveContextPolicy(workspace, task),
    /Hard-linked context exclusion is ambiguous/,
  );
  await fs.unlink(join(root, 'excluded.md'));
  const aliased = {
    ...workspace,
    config: {
      ...workspace.config,
      sources: [...workspace.config.sources, { ...workspace.config.sources[0], id: 'duplicate' }],
    },
  };
  await assert.rejects(
    resolveContextPolicy(aliased, parseTask({ ...task, sources: ['main', 'duplicate'] })),
    /alias the same directory/,
  );
  await assert.rejects(
    resolveContextPolicy(
      workspace,
      parseTask({ ...task, context: [ref('../outside.md', { use: 'exclude' })] }),
    ),
    /escapes source root/,
  );
});

test('excluded explicit inputs and entire source roots fail before a fingerprint can read them', async (t) => {
  const { root, task, workspace } = await setup(
    t,
    (cfg) => {
      cfg.sources[0].inputs = ['src/input.txt'];
    },
    { context: [ref('src/input.txt', { use: 'exclude' })] },
  );
  const policy = await resolveContextPolicy(workspace, task);
  assert.throws(
    () => contextPolicySource(policy, root, workspace.config.sources[0]),
    /conflicts with an explicit source input/,
  );
  await assert.rejects(
    fingerprintSources(workspace, task),
    /conflicts with an explicit source input/,
  );
  const wholeSource = parseTask({ ...task, context: [ref('.', { use: 'exclude' })] });
  await assert.rejects(
    fingerprintSources(workspace, wholeSource),
    /required task or configuration metadata/,
  );
  await assert.rejects(
    fingerprintSources(
      workspace,
      parseTask({ ...task, context: [ref('src', { use: 'exclude' })] }),
    ),
    /conflicts with an explicit source input/,
  );
});
