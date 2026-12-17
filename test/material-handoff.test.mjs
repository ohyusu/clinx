import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { parseTask } from '../dist/schema.js';
import { openWorkspace, fingerprintSources } from '../dist/workspace.js';
import { taskBinding } from '../dist/task.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { inspectMaterials } from '../dist/materials.js';
import { reviewWorkItems } from '../dist/work-items.js';

const ref = (path, extra = {}) => ({ path, why: 'Original supplied test material', ...extra });
const workItem = {
  id: 'preference-contract',
  title: 'Preference consumer contract',
  outcome: 'Agree on confirmed-save and retry behavior',
  sources: ['main'],
  dependsOn: [],
};
async function setup(t, context, editConfig) {
  const originalRoot = await fixture((config) => {
    config.checks[0].command = [
      process.execPath,
      '-e',
      'require("fs").writeFileSync("unexpected-execution", "must not run")',
    ];
    editConfig?.(config);
  });
  t.after(() => fs.rm(originalRoot, { recursive: true, force: true }));
  const workspace = await openWorkspace(originalRoot),
    task = parseTask({ ...contract(), context, workItems: [workItem] });
  await json(join(workspace.root, 'clinx/tasks/change/contract.json'), task);
  return { root: workspace.root, workspace, task };
}
async function assertNoExecution(root) {
  await assert.rejects(fs.stat(join(root, 'unexpected-execution')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(root, '.clinx/runs')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(join(root, '.clinx/host-turns')), { code: 'ENOENT' });
}

test('governed task and handoff bindings change when only a linked image changes outside source inputs', async (t) => {
  const s = await setup(t, [ref('docs/requirement.md', { role: 'requirement' })]);
  await put(
    join(s.root, 'docs/requirement.md'),
    '# Preference requirement\n![Optional design](design.png)',
  );
  await put(join(s.root, 'docs/design.png'), 'Original supplied image bytes');
  const parent = await fs.readFile(join(s.root, 'docs/requirement.md')),
    sourceInputs = await fingerprintSources(s.workspace, s.task),
    originalBinding = await taskBinding(s.workspace, s.task),
    before = await taskHandoff(s.root, 'change', { focus: 'contract' });
  assert.equal(before.snapshot.materials.governed, true);
  assert.equal(before.snapshot.materials.documents[0].assets[0].state, 'local-bytes');
  await put(join(s.root, 'docs/design.png'), 'Revised supplied image bytes');
  assert.deepEqual(await fs.readFile(join(s.root, 'docs/requirement.md')), parent);
  assert.deepEqual(await fingerprintSources(s.workspace, s.task), sourceInputs);
  assert.notEqual(await taskBinding(s.workspace, s.task), originalBinding);
  const changed = await taskHandoff(s.root, 'change', { focus: 'contract' });
  assert.notEqual(changed.digest, before.digest);
  assert.equal(
    changed.snapshot.materials.documents[0].sha256,
    before.snapshot.materials.documents[0].sha256,
  );
  assert.notEqual(
    changed.snapshot.materials.documents[0].assets[0].sha256,
    before.snapshot.materials.documents[0].assets[0].sha256,
  );
  await assert.rejects(
    taskHandoff(s.root, 'change', { focus: 'contract', expectedDigest: before.digest }),
    /changed since inspection/,
  );
  await fs.unlink(join(s.root, 'docs/design.png'));
  const missing = await taskHandoff(s.root, 'change', { focus: 'contract' });
  assert.equal(missing.snapshot.materials.documents[0].assets[0].state, 'missing');
  assert.notEqual(missing.snapshot.taskDigest, changed.snapshot.taskDigest);
  await assertNoExecution(s.root);
});

test('unannotated legacy tasks keep their original task and handoff identity after diagnostic-only image changes', async (t) => {
  const s = await setup(t, [ref('docs/requirement.md')]);
  await put(join(s.root, 'docs/requirement.md'), '# Original request\n![Design](design.png)');
  await put(join(s.root, 'docs/design.png'), 'Original image');
  const savedContract = await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')),
    parent = await fs.readFile(join(s.root, 'docs/requirement.md')),
    expectedLegacy = sha256(
      canonical({ task: s.task, references: [{ ...s.task.context[0], digest: sha256(parent) }] }),
    ),
    before = await taskHandoff(s.root, 'change', { focus: 'contract' }),
    inspectedBefore = await inspectMaterials(s.workspace, s.task);
  assert.equal(await taskBinding(s.workspace, s.task), expectedLegacy);
  assert.equal(Object.hasOwn(before.snapshot, 'materials'), false);
  assert.equal(Object.hasOwn(before.snapshot, 'contextPolicy'), false);
  assert.equal(inspectedBefore.governed, false);
  await put(join(s.root, 'docs/design.png'), 'Updated image changes diagnostics only');
  const inspectedAfter = await inspectMaterials(s.workspace, s.task),
    after = await taskHandoff(s.root, 'change', {
      focus: 'contract',
      expectedDigest: before.digest,
    });
  assert.notEqual(inspectedAfter.digest, inspectedBefore.digest);
  assert.equal(await taskBinding(s.workspace, s.task), expectedLegacy);
  assert.equal(after.digest, before.digest);
  assert.deepEqual(
    await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')),
    savedContract,
  );
  assert.equal(Object.hasOwn(s.task.context[0], 'role'), false);
  await assertNoExecution(s.root);
});

test('shared exclusions keep document bytes and hashes out of normal, proposal and scoped work-item handoffs', async (t) => {
  const s = await setup(
    t,
    [
      ref('docs/requirement.md', { role: 'requirement' }),
      ref('src/private/old-plan.md', { source: 'main', role: 'derived', use: 'include' }),
    ],
    (config) => {
      config.context = [
        {
          path: 'src/private',
          description: 'Excluded historical material',
          when: ['always'],
          use: 'exclude',
        },
        {
          source: 'main',
          path: 'src/private/old-plan.md',
          description: 'Former derived material',
          when: ['always'],
          role: 'derived',
          use: 'include',
        },
      ];
    },
  );
  const excluded = join(s.root, 'src/private/old-plan.md'),
    secretBody = 'ORIGINAL_EXCLUDED_FIXTURE_BODY_MUST_NOT_BE_READ',
    oldHash = sha256(secretBody);
  await put(excluded, secretBody);
  await put(
    join(s.root, 'docs/requirement.md'),
    '# Original requested behavior\n[Excluded attachment](../src/private/old-plan.md)',
  );
  const originalOpen = fs.open;
  let forbiddenReads = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === excluded) {
      forbiddenReads++;
      throw new Error('Excluded file read attempted');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const selection = (await reviewWorkItems(s.root, 'change')).items[0].selection;
    for (const options of [
      { focus: 'contract' },
      { purpose: 'work-items' },
      { focus: 'contract', workItem: selection },
    ]) {
      const before = await taskHandoff(s.root, 'change', options),
        snapshot = before.snapshot;
      assert.equal(snapshot.materials.documents.length, 1);
      assert.equal(snapshot.materials.documents[0].assets[0].state, 'excluded');
      assert.equal(Object.hasOwn(snapshot.materials.documents[0].assets[0], 'sha256'), false);
      assert.equal(
        snapshot.task.context.some((item) => item.path.includes('old-plan')),
        false,
      );
      assert.equal(
        snapshot.references.some((item) => item.path.includes('old-plan')),
        false,
      );
      assert.equal(snapshot.sources[0].exclude.includes('src/private'), true);
      assert.equal(snapshot.contextPolicy.excluded.length, 1);
      assert.equal(before.markdown.includes(secretBody), false);
      assert.equal(before.markdown.includes(oldHash), false);
      await put(excluded, secretBody + ' - revised excluded bytes');
      const after = await taskHandoff(s.root, 'change', {
        ...options,
        expectedDigest: before.digest,
      });
      assert.equal(after.digest, before.digest);
    }
    assert.equal(forbiddenReads, 0);
    await assertNoExecution(s.root);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});

test('material presence and parsing states remain diagnostics without semantic, delivery or acceptance promotion', async (t) => {
  const s = await setup(t, [
    ref('docs/requirement.md', { role: 'requirement' }),
    ref('docs/old-analysis.md', { role: 'derived' }),
  ]);
  const body =
    '# Original requirement only\n![Located bytes](found.png)\n![Missing visual](missing.png)\n![Remote visual](https://assets.example.invalid/visual.png?token=fixture-query)';
  await put(join(s.root, 'docs/requirement.md'), body);
  await put(
    join(s.root, 'docs/old-analysis.md'),
    '# Historical analysis\nThis is not an additional business requirement.',
  );
  await put(join(s.root, 'docs/found.png'), 'These are fixture bytes, not a decoded image');
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => {
    throw new Error('Static materials must not fetch remote locators');
  };
  try {
    const savedContract = await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')),
      handoff = await taskHandoff(s.root, 'change', { purpose: 'work-items' }),
      report = handoff.snapshot.materials;
    assert.equal(report.semanticReview, 'not-performed');
    assert.equal(report.coverage.scope, 'direct-static-links-only');
    assert.deepEqual(
      report.documents[0].assets.map((asset) => asset.state),
      ['local-bytes', 'missing', 'remote-unread'],
    );
    assert.deepEqual(report.documents[1].roles, ['derived']);
    assert.equal(report.documents[0].state, 'local-bytes');
    assert.equal(report.documents[0].parser, 'gfm-html-static-v1');
    for (const key of ['accepted', 'verified', 'complete', 'ready', 'verdict', 'understood'])
      assert.equal(Object.hasOwn(report, key), false);
    assert.match(handoff.markdown, /not evidence that any person or AI understood the content/);
    assert.match(handoff.markdown, /matching hash do not prove image decoding/);
    assert.match(handoff.markdown, /historical context, not additional requirements/);
    assert.match(handoff.markdown, /not native host permissions or a sandbox/);
    assert.equal(handoff.markdown.includes('fixture-query'), false);
    assert.equal(
      handoff.markdown.includes(body),
      false,
      'The handoff contains metadata rather than document contents',
    );
    assert.equal(handoff.snapshot.task.mode, s.task.mode);
    assert.deepEqual(handoff.snapshot.task.authority, s.task.authority);
    assert.deepEqual(
      await fs.readFile(join(s.root, 'clinx/tasks/change/contract.json')),
      savedContract,
    );
    await assertNoExecution(s.root);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
