import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bin, cli, fixture, json } from './helpers.mjs';
import { createProductResource, updateProductResource } from '../dist/product-catalog.js';

function ok(result) {
  assert.equal(result.status, 0, result.err);
  return result.out;
}
test('native CLI discovers exact resources, adopts a saved version and manages local Skill files without a Workbench server', async (t) => {
  const root = await fixture();
  t.after(() => rm(root, { recursive: true, force: true }));
  const content = Buffer.from('# Boundary guide\n');
  const { resource } = await createProductResource(root, {
    requestId: randomUUID(),
    resource: {
      name: 'Boundary review',
      type: 'skill',
      skillName: 'boundary-review',
      description: 'Use for a precise boundary review.',
      content: 'Read [guide](references/guide.md).',
      defaultUse: 'method',
      skillFiles: [{ path: 'references/guide.md', dataBase64: content.toString('base64') }],
    },
  });
  const search = ok(cli(root, 'resource', 'search', 'boundary', '--type', 'skill'));
  assert.equal(search.resources.length, 1);
  assert.equal(search.resources[0].id, resource.id);
  assert.equal(Object.hasOwn(search.resources[0], 'content'), false);
  assert.equal(Object.hasOwn(search.resources[0], 'skillFiles'), false);
  assert.equal(
    ok(cli(root, 'resource', 'search', 'boundary', '--type', 'knowledge')).resources.length,
    0,
  );
  assert.equal(
    cli(root, 'resource', 'search', 'boundary', '--type', 'skill', '--type', 'knowledge').status,
    3,
  );
  const selected = ok(cli(root, 'resource', 'show', resource.id));
  assert.equal(selected.resource.revision, 1);
  assert.equal(selected.digest, search.resources[0].digest);
  assert.equal(selected.resource.skillFiles[0].dataBase64, content.toString('base64'));
  const human = spawnSync(
    process.execPath,
    [bin, '--root', root, 'resource', 'show', resource.id],
    { encoding: 'utf8' },
  );
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /references\/guide\.md/);
  assert.doesNotMatch(human.stdout, new RegExp(content.toString('base64')));
  const snapshotId = randomUUID();
  const selectionFile = join(root, 'selection.json');
  await json(selectionFile, {
    id: snapshotId,
    resourceId: resource.id,
    taskId: 'change',
    expectedRevision: 1,
    expectedDigest: selected.digest,
  });
  assert.equal(cli(root, 'resource', 'capture', '--file', selectionFile).status, 3);
  await assert.rejects(
    stat(join(root, '.clinx/product-materials/snapshots', snapshotId + '.json')),
    { code: 'ENOENT' },
  );
  const snapshot = ok(cli(root, 'resource', 'capture', '--file', selectionFile, '--apply'));
  assert.equal(snapshot.id, snapshotId);
  assert.deepEqual(
    ok(cli(root, 'resource', 'capture', '--file', selectionFile, '--apply')),
    snapshot,
  );
  const readSnapshot = (...args) =>
    cli(root, 'resource', 'snapshot', snapshotId, '--digest', snapshot.contentDigest, ...args);
  assert.equal(readSnapshot('--task', 'change').status, 3);
  assert.equal(readSnapshot('--attachment', '../guide.md').status, 3);
  assert.equal(cli(root, 'resource', 'snapshot', snapshotId, '--digest', '0'.repeat(64)).status, 3);
  assert.equal(ok(readSnapshot()).contentDigest, snapshot.contentDigest);
  assert.deepEqual(
    Buffer.from(
      ok(readSnapshot('--attachment', 'references/guide.md')).attachment.dataBase64,
      'base64',
    ),
    content,
  );
  const contract = join(root, 'clinx/tasks/change/contract.json');
  const original = await readFile(contract);
  const decisionId = randomUUID(),
    decisionFile = join(root, 'decision.json');
  await json(decisionFile, {
    id: decisionId,
    taskId: 'change',
    snapshotId,
    decision: 'adopt',
    useAs: 'method',
    reason: 'Reuse the reviewed boundary guidance.',
  });
  const preview = ok(cli(root, 'resource', 'adopt', '--file', decisionFile));
  assert.deepEqual(await readFile(contract), original);
  assert.equal(cli(root, 'resource', 'adopt', '--file', decisionFile, '--apply').status, 3);
  const notRecorded = cli(root, 'resource', 'decision', decisionId);
  assert.equal(notRecorded.status, 2);
  assert.equal(notRecorded.out.state, 'absent');
  const receipt = ok(
    cli(
      root,
      'resource',
      'adopt',
      '--file',
      decisionFile,
      '--apply',
      '--digest',
      preview.previewDigest,
    ),
  );
  assert.equal(receipt.state, 'adopted');
  assert.deepEqual(ok(cli(root, 'resource', 'decision', decisionId)).receipt, receipt);
  const adopted = await readFile(contract);
  assert.notDeepEqual(adopted, original);
  assert.equal(JSON.parse(adopted.toString()).context[0].material.snapshotId, snapshotId);
  const selectedAttachment = ok(
    readSnapshot('--task', 'change', '--attachment', 'references/guide.md'),
  );
  assert.equal(selectedAttachment.taskId, 'change');
  assert.equal(selectedAttachment.attachment.text, content.toString());
  assert.equal(selectedAttachment.executed, false);
  const handoff = ok(cli(root, 'task', 'handoff', 'change'));
  assert.match(handoff.markdown, /resource snapshot ID --digest HASH --task CURRENT_TASK_ID/);
  const configPath = join(root, 'clinx.config.json');
  const oldConfig = JSON.parse(await readFile(configPath, 'utf8'));
  const taskRef = JSON.parse(adopted.toString()).context[0];
  for (const path of [taskRef.path, '.clinx/product-materials/snapshots/' + snapshotId + '.json']) {
    await json(configPath, {
      ...oldConfig,
      context: [
        ...(oldConfig.context ?? []),
        { path, description: 'Explicitly exclude this material', when: ['always'], use: 'exclude' },
      ],
    });
    const excluded = readSnapshot('--task', 'change', '--attachment', 'references/guide.md');
    assert.equal(excluded.status, 3);
    assert.match(excluded.err, /not an exact readable reference/);
  }
  await json(configPath, oldConfig);
  const originalDocument = await readFile(join(root, taskRef.path));
  const changedContract = JSON.parse(adopted.toString());
  changedContract.context[0].path = 'src/input.txt';
  await json(contract, changedContract);
  await json(configPath, {
    ...oldConfig,
    context: [
      ...(oldConfig.context ?? []),
      { path: taskRef.path, description: 'Exclude original', when: ['always'], use: 'exclude' },
    ],
  });
  // Even if the original document is unreadable, a forged reference must be
  // refused before opening it.
  await writeFile(join(root, taskRef.path), 'Do not read this document');
  const forged = readSnapshot('--task', 'change', '--attachment', 'references/guide.md');
  assert.equal(forged.status, 3);
  assert.match(forged.err, /does not match the saved resource locator/);
  await writeFile(join(root, taskRef.path), originalDocument);
  await writeFile(contract, adopted);
  await json(configPath, oldConfig);
  const projectFile = join(root, 'project.json');
  await json(projectFile, {
    connectionId: null,
    resourceId: resource.id,
    revision: 1,
    digest: selected.digest,
  });
  const projection = ok(cli(root, 'resource', 'project', '--file', projectFile));
  assert.equal(projection.applied, false);
  const skill = join(root, '.agents/skills/boundary-review');
  await assert.rejects(stat(skill), { code: 'ENOENT' });
  assert.equal(
    cli(root, 'resource', 'project', '--file', projectFile, '--apply', '--digest', '0'.repeat(64))
      .status,
    3,
  );
  const installed = ok(
    cli(
      root,
      'resource',
      'project',
      '--file',
      projectFile,
      '--apply',
      '--digest',
      projection.previewDigest,
    ),
  );
  assert.equal(installed.outputVerified, true);
  assert.equal(installed.hostDiscovery, 'not-checked');
  assert.deepEqual(await readFile(join(skill, 'references/guide.md')), content);
  assert.deepEqual(await readFile(contract), adopted);
  assert.equal(ok(cli(root, 'skill', 'managed')).items[0].state, 'verified');
  await updateProductResource(root, resource.id, {
    requestId: randomUUID(),
    expectedRevision: 1,
    changes: { status: 'archived' },
  });
  assert.deepEqual(
    Buffer.from(
      ok(readSnapshot('--task', 'change', '--attachment', 'references/guide.md')).attachment
        .dataBase64,
      'base64',
    ),
    content,
  );
  const remove = ok(cli(root, 'skill', 'manage', 'boundary-review', '--action', 'remove'));
  assert.equal(remove.applied, false);
  const removed = ok(
    cli(
      root,
      'skill',
      'manage',
      'boundary-review',
      '--action',
      'remove',
      '--apply',
      '--digest',
      remove.previewDigest,
    ),
  );
  assert.equal(removed.outputVerified, true);
  await assert.rejects(stat(skill), { code: 'ENOENT' });
  assert.deepEqual(await readFile(contract), adopted);
  assert.deepEqual(ok(cli(root, 'skill', 'managed')).items, []);
});
