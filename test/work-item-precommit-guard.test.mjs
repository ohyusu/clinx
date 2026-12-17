import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { fixture, json, put } from './helpers.mjs';
import { taskHandoff } from '../dist/task-handoff.js';
import { reviewWorkItems, previewWorkItems, saveWorkItems } from '../dist/work-items.js';
import { previewWorkItemProposal, saveWorkItemProposal } from '../dist/work-item-proposals.js';

async function setup(t, includeTaskFiles = false) {
  const root = await fs.realpath(
    await fixture((config) => {
      if (includeTaskFiles) config.sources[0].inputs.push('clinx');
    }),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const taskDir = join(root, 'clinx/tasks/change'),
    contractFile = join(taskDir, 'contract.json');
  const initial = await reviewWorkItems(root, 'change');
  const draft = {
    expectedConfigDigest: initial.configDigest,
    expectedContractDigest: initial.contractDigest,
    reason: 'Review a suggested independent outcome',
    workItems: [
      {
        id: 'consumer',
        title: 'Consumer result',
        outcome: 'A reviewed consumer output',
        sources: ['main'],
        dependsOn: [],
      },
    ],
  };
  const preview = await previewWorkItems(root, 'change', draft);
  const handoff = await taskHandoff(root, 'change', { purpose: 'work-items' });
  return {
    root,
    taskDir,
    contractFile,
    original: await fs.readFile(contractFile),
    input: { ...draft, expectedPreviewDigest: preview.digest },
    handoff,
  };
}
async function assertUnlocked(root) {
  await assert.rejects(fs.stat(join(root, '.clinx/write.lock')), { code: 'ENOENT' });
}

test('a context change at lock acquisition is refused before revision staging and preserves the original declaration', async (t) => {
  const s = await setup(t),
    originalOpen = fs.open;
  let injected = false,
    guarded = 0;
  fs.open = async (path, ...options) => {
    if (
      !injected &&
      String(path).startsWith(join(s.root, '.clinx/.clinx-write-')) &&
      options[0] === 'wx'
    ) {
      injected = true;
      // The ordinary preview has finished. An external source writer acts while
      // this operation reaches lock acquisition, before the held-lock guard.
      await put(join(s.root, 'src/input.txt'), 'Changed while acquiring the write lock');
    }
    return originalOpen(path, ...options);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      saveWorkItems(s.root, 'change', s.input, async () => {
        guarded++;
        assert.ok(await fs.stat(join(s.root, '.clinx/write.lock')));
        await taskHandoff(s.root, 'change', {
          purpose: 'work-items',
          expectedDigest: s.handoff.digest,
        });
      }),
      /continuation changed since inspection/,
    );
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  assert.equal(injected, true);
  assert.equal(guarded, 1);
  assert.deepEqual(await fs.readFile(s.contractFile), s.original);
  assert.deepEqual(await fs.readdir(s.taskDir), ['contract.json']);
  await assertUnlocked(s.root);
});

test('the held-lock guard runs once before its own staging can pollute task-directory source fingerprints', async (t) => {
  const s = await setup(t, true);
  let guarded = 0;
  await saveWorkItems(s.root, 'change', s.input, async () => {
    guarded++;
    assert.ok(await fs.stat(join(s.root, '.clinx/write.lock')));
    assert.deepEqual(await fs.readdir(s.taskDir), ['contract.json']);
    await taskHandoff(s.root, 'change', {
      purpose: 'work-items',
      expectedDigest: s.handoff.digest,
    });
  });
  assert.equal(guarded, 1);
  assert.deepEqual(
    JSON.parse(await fs.readFile(s.contractFile, 'utf8')).workItems,
    s.input.workItems,
  );
  const histories = await fs.readdir(join(s.taskDir, 'revisions'));
  assert.equal(histories.length, 1);
  assert.match(histories[0], /\.json$/);
  assert.deepEqual((await fs.readdir(s.taskDir)).sort(), ['contract.json', 'revisions']);
  await assertUnlocked(s.root);
});

test('the original final contract CAS still protects an external edit during the asynchronous guard', async (t) => {
  const s = await setup(t),
    changed = { ...JSON.parse(s.original), title: 'External requirement edit' };
  await assert.rejects(
    saveWorkItems(s.root, 'change', s.input, async () => {
      await json(s.contractFile, changed);
    }),
    /Task contract changed during revision/,
  );
  assert.deepEqual(JSON.parse(await fs.readFile(s.contractFile, 'utf8')), changed);
  assert.deepEqual(await fs.readdir(join(s.taskDir, 'revisions')), []);
  assert.deepEqual((await fs.readdir(s.taskDir)).sort(), ['contract.json', 'revisions']);
  await assertUnlocked(s.root);
});

test('a configuration edit during the guard is refused before staging and is not overwritten', async (t) => {
  const s = await setup(t),
    configFile = join(s.root, 'clinx.config.json');
  const changed = {
    ...JSON.parse(await fs.readFile(configFile, 'utf8')),
    name: 'external-configuration-edit',
  };
  await assert.rejects(
    saveWorkItems(s.root, 'change', s.input, async () => {
      await json(configFile, changed);
    }),
    /Workspace configuration changed since inspection/,
  );
  assert.deepEqual(JSON.parse(await fs.readFile(configFile, 'utf8')), changed);
  assert.deepEqual(await fs.readFile(s.contractFile), s.original);
  assert.deepEqual(await fs.readdir(s.taskDir), ['contract.json']);
  await assertUnlocked(s.root);
});

test('an obsolete declaration fails its existing CAS without calling the optional guard', async (t) => {
  const s = await setup(t);
  let guarded = 0;
  await saveWorkItems(s.root, 'change', s.input);
  await assert.rejects(
    saveWorkItems(s.root, 'change', s.input, () => {
      guarded++;
    }),
    /Task agreement changed since inspection/,
  );
  assert.equal(guarded, 0);
  assert.equal((await fs.readdir(join(s.taskDir, 'revisions'))).length, 1);
  await assertUnlocked(s.root);
});

test('actual proposal saves reject source or referenced-requirement changes introduced at lock acquisition', async (t) => {
  for (const kind of ['source', 'reference']) {
    const s = await setup(t);
    const reference = join(s.root, 'docs/requirement.md');
    if (kind === 'reference') {
      await put(reference, 'The original requirement');
      const task = JSON.parse(await fs.readFile(s.contractFile, 'utf8'));
      await json(s.contractFile, {
        ...task,
        context: [
          { source: 'main', path: 'docs/requirement.md', why: 'Original requirement facts' },
        ],
      });
    }
    const basis = await taskHandoff(s.root, 'change', { purpose: 'work-items' });
    const proposal = {
      version: 1,
      kind: 'clinx-work-items',
      taskId: 'change',
      basisDigest: basis.digest,
      summary: 'An explicitly reviewed suggested outcome',
      questions: [],
      workItems: s.input.workItems,
    };
    const draft = {
      source: { text: JSON.stringify(proposal) },
      workItems: proposal.workItems,
      reason: 'Review this proposed division',
    };
    const preview = await previewWorkItemProposal(s.root, 'change', draft);
    const original = await fs.readFile(s.contractFile),
      originalOpen = fs.open;
    let injected = false;
    fs.open = async (path, ...options) => {
      if (
        !injected &&
        String(path).startsWith(join(s.root, '.clinx/.clinx-write-')) &&
        options[0] === 'wx'
      ) {
        injected = true;
        await put(
          kind === 'source' ? join(s.root, 'src/input.txt') : reference,
          'Changed after proposal preparation reached the writer lock',
        );
      }
      return originalOpen(path, ...options);
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        saveWorkItemProposal(s.root, 'change', {
          ...draft,
          expectedProposalDigest: preview.proposalDigest,
          expectedPreviewDigest: preview.previewDigest,
        }),
        /continuation changed since inspection/,
        kind,
      );
    } finally {
      fs.open = originalOpen;
      syncBuiltinESMExports();
    }
    assert.equal(injected, true, kind);
    assert.deepEqual(await fs.readFile(s.contractFile), original, kind);
    assert.deepEqual(await fs.readdir(s.taskDir), ['contract.json'], kind);
    await assertUnlocked(s.root);
  }
});
