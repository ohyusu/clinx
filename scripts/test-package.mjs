import { spawn, spawnSync } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  writeFile,
  unlink,
} from 'node:fs/promises';
import { join, delimiter, resolve, dirname, relative, isAbsolute } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { root, config as fixtureConfig, contract as fixtureContract } from '../test/helpers.mjs';
import { newGitFixture, skillPath, entryText } from '../test/git-skill-fixture.mjs';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { assertPublicFile, releaseFindings } from './release-scan.mjs';

const temp = await mkdtemp(join(tmpdir(), 'clinx-package-'));
const run = (command, args, cwd) => {
  if (command.endsWith('/.bin/clinx') && !args.includes('--version') && !args.includes('--help'))
    args = [...args, '--json'];
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 120000 });
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
  return result.stdout;
};
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== '--tarball' || !args[1].trim()))
  throw new Error('Usage: npm run test:package -- [--tarball PATH]');
// An explicit candidate is tested without repacking or modifying its bytes.
const built = args.length
  ? null
  : JSON.parse(
      run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', temp], root),
    )[0];
const tarball = args.length ? resolve(args[1]) : join(temp, built.filename);
const digest = async () =>
  createHash('sha256')
    .update(await readFile(tarball))
    .digest('hex');
const beforeDigest = await digest();
const members = run('tar', ['-tzf', tarball], temp)
  .trim()
  .split('\n')
  .filter((path) => !path.endsWith('/'));
assert.equal(new Set(members).size, members.length, 'Duplicate archive members');
for (const path of members)
  assert.ok(
    path.startsWith('package/') &&
      path.split('/').every((part) => part && part !== '.' && part !== '..') &&
      !path.includes('\\'),
    'Unsafe archive member',
  );
const pack = { files: members.map((path) => ({ path: path.slice('package/'.length) })) };
for (const file of pack.files) {
  assert.deepEqual(releaseFindings(file.path, ''), [], file.path);
}
assert.ok(pack.files.some((f) => f.path === 'templates/workspace/clinx.config.json'));
assert.ok(pack.files.some((f) => f.path === 'skills/clinx-delivery/SKILL.md'));
assert.ok(pack.files.some((f) => f.path === 'npm-shrinkwrap.json'));
for (const path of [
  'skills/clinx-knowledge/SKILL.md',
  'skills/clinx-knowledge/LICENSE',
  'skills/clinx-knowledge/references/knowledge.md',
  'skills/clinx-knowledge/references/code-intelligence.md',
  'skills/clinx-delivery/references/knowledge.md',
  'docs/en/knowledge.md',
  'docs/zh-CN/knowledge.md',
  'evals/knowledge/prepare.mjs',
  'evals/knowledge/scenario.mjs',
  'evals/context/prepare.mjs',
  'evals/benchmark/scripts/aggregate-core.mjs',
  'evals/benchmark/scripts/report.mjs',
  'evals/benchmark/scripts/report-html.mjs',
  'evals/benchmark/scripts/grade.mjs',
  'evals/benchmark/scripts/grade-worker.mjs',
  'evals/benchmark/scripts/grade-contract.mjs',
  'evals/benchmark/scripts/candidate-runtime.mjs',
  'evals/benchmark/scripts/candidate-process.mjs',
  'evals/benchmark/scripts/regression-oracle.mjs',
  'evals/benchmark/scripts/validate-pack.mjs',
  'docs/en/project-context.md',
  'docs/zh-CN/project-context.md',
  'skills/clinx-knowledge/references/project-context.md',
  'skills/clinx-delivery/references/project-context.md',
  'skills/clinx-delivery/references/delivery.md',
  'skills/clinx-delivery/references/runtime.md',
  'skills/clinx-delivery/references/collaboration.md',
  'docs/en/collaboration.md',
  'docs/zh-CN/collaboration.md',
  'docs/en/hands-on.md',
  'docs/zh-CN/hands-on.md',
  'docs/en/workspace.md',
  'docs/zh-CN/workspace.md',
  'examples/multi-source/workspace/knowledge/system-map.md',
  'examples/multi-source/workspace/clinx/tasks/visible-notices/prd.md',
  'examples/multi-source/workspace/clinx/tasks/visible-notices/design.md',
  'skills/clinx-delivery/references/integration.md',
  'skills/clinx-delivery/LICENSE',
  'templates/workspace/clinx/system-map.md',
  'templates/workspace/clinx/local-guide.md',
  'templates/workspace/clinx/task-brief.md',
  'examples/reading-list/server.mjs',
  'examples/reading-list/public/app.js',
  'examples/reading-list/public/index.html',
  'examples/reading-list/public/style.css',
  'examples/reading-list/test/http.test.mjs',
  'evals/prepare.mjs',
  'evals/run-codex-pair.mjs',
  'evals/grade-cold-start.mjs',
  'evals/grade-bulk-reset.mjs',
  'evals/fixtures/bulk-reset/PRD.md',
  'evals/fixtures/bulk-reset/gateway.mjs',
  'evals/fixtures/noticeboard/service/src/server.mjs',
  'skills/clinx-delivery/references/cold-start.md',
  'schemas/evidence-input.schema.json',
  'schemas/feedback-input.schema.json',
  'schemas/feedback-update-input.schema.json',
  'schemas/feedback-event.schema.json',
  'dist/task-revision-transaction.js',
  'dist/task-revision-transaction.js.map',
  'dist/work-items.js',
  'dist/work-items.js.map',
  'dist/work-item-proposals.js',
  'dist/work-item-proposals.js.map',
  'dist/work-item-adoptions.js',
  'dist/work-item-adoptions.js.map',
  'dist/review-saved-context.js',
  'dist/review-saved-context.js.map',
  'dist/context-policy.js',
  'dist/context-policy.js.map',
  'dist/material-links.js',
  'dist/material-links.js.map',
  'dist/materials.js',
  'dist/materials.js.map',
  'dist/review-materials.js',
  'dist/review-materials.js.map',
  'dist/investigation-archive.js',
  'dist/investigation-archive.js.map',
  'dist/investigations.js',
  'dist/investigations.js.map',
  'dist/investigation-inputs.js',
  'dist/investigation-inputs.js.map',
  'dist/investigation-summary.js',
  'dist/investigation-summary.js.map',
  'dist/investigation-decisions.js',
  'dist/investigation-decisions.js.map',
  'dist/investigation-decision-values.js',
  'dist/investigation-decision-values.js.map',
  'dist/investigation-decision-basis.js',
  'dist/investigation-decision-basis.js.map',
  'dist/investigation-decision-provenance.js',
  'dist/investigation-decision-provenance.js.map',
  'dist/investigation-decision-impact.js',
  'dist/investigation-decision-impact.js.map',
  'dist/requirement-inquiry.js',
  'dist/requirement-inquiry.js.map',
  'dist/review-requirement-inquiry-ui.js',
  'dist/review-requirement-inquiry-ui.js.map',
  'schemas/requirement-inquiry-input.schema.json',
  'schemas/requirement-inquiry-request.schema.json',
  'schemas/requirement-inquiry-handoff.schema.json',
  'dist/delivery-authorization.js',
  'dist/delivery-delegation.js',
  'dist/delivery-cycle.js',
  'dist/delivery-cycle.js.map',
  'dist/delivery-progress.js',
  'dist/delivery-progress.js.map',
  'dist/delivery-decisions.js',
  'dist/delivery-decisions.js.map',
  'dist/review-delivery-delegation-ui.js',
  'dist/review-delivery-decisions-ui.js',
  'schemas/delivery-authorization-preview-input.schema.json',
  'schemas/delivery-authorization-save-input.schema.json',
  'schemas/delivery-authorization.schema.json',
  'schemas/delivery-authorization-revision.schema.json',
  'schemas/delivery-start-input.schema.json',
  'schemas/delivery-start-request.schema.json',
  'schemas/delivery-progress.schema.json',
  'schemas/delivery-decision-input.schema.json',
  'dist/investigation-delegation.js',
  'dist/investigation-delegation.js.map',
  'dist/investigation-reader.js',
  'dist/investigation-reader.js.map',
  'dist/review-investigation-delegation-ui.js',
  'dist/review-investigation-delegation-ui.js.map',
  'dist/review-investigation-ui.js',
  'dist/review-investigation-ui.js.map',
  'schemas/investigation-selection.schema.json',
  'schemas/investigation-prepare.schema.json',
  'schemas/investigation-report.schema.json',
  'schemas/investigation-input-record.schema.json',
  'schemas/investigation-decision-input.schema.json',
  'schemas/investigation-read-plan.schema.json',
  'schemas/investigation-read-request-input.schema.json',
  'schemas/investigation-read-request.schema.json',
  'schemas/investigation-read-receipt.schema.json',
  'schemas/investigation-delegation-input.schema.json',
  'dist/review-work-item-proposal-ui.js',
  'dist/review-work-item-proposal-ui.js.map',
  'schemas/work-item-proposal.schema.json',
  'schemas/work-item-adoption-reference.schema.json',
  'schemas/work-item-proposal-adoption.schema.json',
  'schemas/work-item-proposal-source.schema.json',
  'schemas/work-item-proposal-preview.schema.json',
  'schemas/work-item-proposal-save.schema.json',
  'dist/review-work-items-ui.js',
  'dist/review-work-items-ui.js.map',
  'schemas/work-item-selection.schema.json',
  'schemas/review-work-items-input.schema.json',
  'schemas/review-work-items-save.schema.json',
  'schemas/work-item-progress-input.schema.json',
  'schemas/work-item-progress-record.schema.json',
  'dist/scenario-review.js',
  'dist/scenario-review.js.map',
  'dist/review-scenario-review-ui.js',
  'dist/review-scenario-review-ui.js.map',
  'schemas/scenario-review-input.schema.json',
  'schemas/scenario-review-record.schema.json',
  'schemas/host-continuation-input.schema.json',
  'schemas/host-continuation-request.schema.json',
  'schemas/host-continuation-result.schema.json',
  'dist/host-continuation.js',
  'dist/host-sessions.js',
  'schemas/host-sessions-input.schema.json',
  'dist/metrics.js',
  'dist/metrics.js.map',
  'dist/activity-ledger.js',
  'dist/activity-ledger.js.map',
  'dist/team-postgres.js',
  'dist/team-postgres.js.map',
  'schemas/activity-configuration.schema.json',
  'schemas/activity-capture.schema.json',
  'schemas/activity-fact.schema.json',
  'schemas/metric-event-input.schema.json',
  'schemas/metric-event.schema.json',
  'docs/en/metrics.md',
  'docs/zh-CN/metrics.md',
  'dist/workspace-definition.js',
  'dist/workspace-definition.js.map',
  'dist/review-workspace-definition-ui.js',
  'dist/review-workspace-definition-ui.js.map',
  'dist/workspace-task-scope.js',
  'dist/team-client.js',
  'dist/team-client.js.map',
  'dist/team-links.js',
  'dist/team-links.js.map',
  'dist/team-candidates.js',
  'dist/team-candidates.js.map',
  'dist/team-feedback.js',
  'dist/team-feedback.js.map',
  'dist/review-team.js',
  'dist/review-team.js.map',
  'dist/review-team-ui.js',
  'dist/review-team-ui.js.map',
  'schemas/team-business-source.schema.json',
  'schemas/team-event-selection.schema.json',
  'schemas/team-responsibility-input.schema.json',
  'schemas/team-responsibility-save.schema.json',
  'schemas/team-responsibility-state.schema.json',
  'schemas/team-responsibility-view.schema.json',
  'schemas/team-event-view.schema.json',
  'schemas/team-event-observation.schema.json',
  'schemas/team-feedback-handling-input.schema.json',
  'schemas/team-feedback-handling-save.schema.json',
  'schemas/team-feedback-handling-view.schema.json',
  'schemas/team-feedback-handling-list.schema.json',
  'schemas/team-work-view.schema.json',
  'schemas/team-work-query.schema.json',
  'schemas/team-work-page.schema.json',
  'dist/team-work-query.js',
  'dist/team-work-query.js.map',
  'schemas/team-feedback-source.schema.json',
  'schemas/team-connection-input.schema.json',
  'schemas/team-link-input.schema.json',
  'schemas/team-candidate-publication-input.schema.json',
  'schemas/team-feedback-adoption-input.schema.json',
  'schemas/team-remote-action-input.schema.json',
  'docs/en/team-workflow.md',
  'docs/zh-CN/team-workflow.md',
  'dist/team-store.js',
  'dist/team-store.js.map',
  'dist/team-server.js',
  'dist/team-server.js.map',
  'dist/team-ui.js',
  'dist/team-ui.js.map',
  'dist/team-share.js',
  'dist/team-share.js.map',
  'schemas/workspace-definition.schema.json',
  'schemas/workspace-definition-input.schema.json',
  'schemas/workspace-definition-apply.schema.json',
  'schemas/team-workspace.schema.json',
  'schemas/team-member-input.schema.json',
  'schemas/team-member-view.schema.json',
  'schemas/team-requirement-create.schema.json',
  'schemas/team-requirement-revision.schema.json',
  'schemas/team-requirement-view.schema.json',
  'schemas/team-candidate-save.schema.json',
  'schemas/team-candidate-reference.schema.json',
  'schemas/team-decision-save.schema.json',
  'schemas/team-feedback-save.schema.json',
  'schemas/team-event.schema.json',
  'schemas/team-mutation-receipt.schema.json',
  'schemas/team-share-input.schema.json',
  'schemas/team-share-request.schema.json',
  'schemas/team-share-attempt.schema.json',
  'schemas/team-updates-selection.schema.json',
  'docs/en/team-service.md',
  'docs/zh-CN/team-service.md',
  'docs/en/workspace-reuse.md',
  'docs/zh-CN/workspace-reuse.md',
  'dist/workspace-task-scope.js.map',
  'dist/host-goal-history.js',
  'dist/host-goal-history.js.map',
])
  assert.ok(
    pack.files.some((f) => f.path === path),
    `Missing packaged asset: ${path}`,
  );
run(
  'npm',
  [
    'install',
    '--prefix',
    temp,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--registry=https://registry.npmjs.org',
    tarball,
  ],
  temp,
);
const binary = join(temp, 'node_modules/.bin/clinx');
const installed = join(temp, 'node_modules/clinx');
// Exercise the installed portable Work commit and receipt, not a source-only helper.
const transactionRoot = join(temp, 'installed-work-transaction');
await mkdir(join(transactionRoot, 'src'), { recursive: true });
await mkdir(join(transactionRoot, 'clinx/tasks/change'), { recursive: true });
await writeFile(join(transactionRoot, 'src/input.txt'), 'Original packaged task input.\\n');
await writeFile(join(transactionRoot, 'clinx.config.json'), JSON.stringify(fixtureConfig()));
const transactionContract = join(transactionRoot, 'clinx/tasks/change/contract.json');
await writeFile(transactionContract, JSON.stringify(fixtureContract()));
const transactionBefore = await readFile(transactionContract);
const nextContract = join(temp, 'installed-reviewed-revision.json');
await writeFile(
  nextContract,
  JSON.stringify({ ...fixtureContract(), outcome: 'Explicit packaged revision' }),
);
const transactionCommand = (...args) =>
  JSON.parse(run(binary, ['--root', transactionRoot, ...args], temp));
assert.equal(transactionCommand('task', 'revision-recover', 'change').state, 'none');
const transaction = transactionCommand(
  'task',
  'revise',
  'change',
  '--file',
  nextContract,
  '--reason',
  'Explicit package fixture revision',
);
const transactionReceipt = transactionCommand(
  'task',
  'revision-receipt',
  'change',
  '--record',
  transaction.revision,
);
assert.equal(transactionReceipt.receipt.observation.state, 'replacement-observed');
assert.equal(
  transactionReceipt.receipt.intent.before,
  createHash('sha256').update(transactionBefore).digest('hex'),
);
assert.equal(
  transactionReceipt.receipt.intent.after,
  createHash('sha256')
    .update(await readFile(transactionContract))
    .digest('hex'),
);
assert.equal(transactionCommand('task', 'revision-recover', 'change').state, 'none');

// The native resource flow must work from the actual installed distribution,
// not only from a source checkout or a Workbench process.
const packagedCatalogRoot = join(temp, 'installed resource workspace');
await mkdir(packagedCatalogRoot);
const packagedCatalogApi = await import(
  pathToFileURL(join(installed, 'dist/product-catalog.js')).href
);
const packagedResource = (
  await packagedCatalogApi.createProductResource(packagedCatalogRoot, {
    requestId: randomUUID(),
    resource: {
      type: 'skill',
      name: 'Packaged boundary review',
      skillName: 'packaged-boundary',
      description: 'Review the fixture boundary.',
      content: 'Read [guide](references/guide.md).',
      skillFiles: [
        {
          path: 'references/guide.md',
          dataBase64: Buffer.from('Packaged guide\n').toString('base64'),
        },
      ],
    },
  })
).resource;
const resourceCommand = (...args) =>
  JSON.parse(run(binary, ['--root', packagedCatalogRoot, ...args], temp));
// Migrate the actual installed workspace before exercising its existing resource
// capture, adoption, projection and collection APIs. Keep the archived JSON exact.
const packagedCatalogIndex = join(packagedCatalogRoot, '.clinx/product-catalog/index.json');
const originalCatalogIndex = await readFile(packagedCatalogIndex);
const migration = resourceCommand('resource', 'catalog-migrate');
assert.equal(migration.state, 'files');
assert.equal(migration.summary.committed, 1);
assert.equal(
  resourceCommand('resource', 'catalog-migrate', '--apply', '--digest', migration.migrationDigest)
    .state,
  'sqlite',
);
assert.deepEqual(await readFile(packagedCatalogIndex), originalCatalogIndex);
assert.equal(resourceCommand('resource', 'catalog-migrate').state, 'sqlite');
const foundResource = resourceCommand('resource', 'search', 'boundary', '--type', 'skill');
assert.equal(foundResource.resources[0].id, packagedResource.id);
assert.equal(Object.hasOwn(foundResource.resources[0], 'skillFiles'), false);
const packagedResourceDetail = resourceCommand('resource', 'show', packagedResource.id);
const packagedCaptureInput = join(temp, 'packaged-capture-selection.json');
const packagedSnapshotId = randomUUID();
await writeFile(
  packagedCaptureInput,
  JSON.stringify({
    id: packagedSnapshotId,
    resourceId: packagedResource.id,
    expectedRevision: packagedResource.revision,
    expectedDigest: packagedResourceDetail.digest,
  }),
);
const packagedSnapshot = resourceCommand(
  'resource',
  'capture',
  '--file',
  packagedCaptureInput,
  '--apply',
);
const packagedAttachment = resourceCommand(
  'resource',
  'snapshot',
  packagedSnapshotId,
  '--digest',
  packagedSnapshot.contentDigest,
  '--attachment',
  'references/guide.md',
);
assert.equal(packagedAttachment.attachment.text, 'Packaged guide\n');
assert.equal(packagedAttachment.executed, false);

const packagedProjectionInput = join(temp, 'packaged-resource-selection.json');
await writeFile(
  packagedProjectionInput,
  JSON.stringify({
    connectionId: null,
    resourceId: packagedResource.id,
    revision: packagedResource.revision,
    digest: packagedResourceDetail.digest,
  }),
);
const packagedProjectionPreview = resourceCommand(
  'resource',
  'project',
  '--file',
  packagedProjectionInput,
);
assert.equal(packagedProjectionPreview.applied, false);
assert.equal(
  resourceCommand(
    'resource',
    'project',
    '--file',
    packagedProjectionInput,
    '--apply',
    '--digest',
    packagedProjectionPreview.previewDigest,
  ).outputVerified,
  true,
);
const packagedSkillFile = join(
  packagedCatalogRoot,
  '.agents/skills/packaged-boundary/references/guide.md',
);
assert.equal(await readFile(packagedSkillFile, 'utf8'), 'Packaged guide\n');
assert.equal(resourceCommand('skill', 'managed').items[0].state, 'verified');
const packagedRemovePreview = resourceCommand(
  'skill',
  'manage',
  'packaged-boundary',
  '--action',
  'remove',
);
assert.equal(
  resourceCommand(
    'skill',
    'manage',
    'packaged-boundary',
    '--action',
    'remove',
    '--apply',
    '--digest',
    packagedRemovePreview.previewDigest,
  ).outputVerified,
  true,
);
await assert.rejects(readFile(packagedSkillFile), { code: 'ENOENT' });
assert.deepEqual(resourceCommand('skill', 'managed').items, []);
const packagedGit = await newGitFixture(temp);
const gitImportSelection = join(temp, 'packaged-git-skill-selection.json');
const gitImportRequestId = randomUUID();
await writeFile(
  gitImportSelection,
  JSON.stringify({
    requestId: gitImportRequestId,
    repository: packagedGit.repository,
    commit: packagedGit.v1,
    path: skillPath,
  }),
);
const gitPreview = resourceCommand('resource', 'import-git', '--file', gitImportSelection);
assert.equal(gitPreview.applied, false);
assert.equal(gitPreview.resource.gitSkillSource.header + gitPreview.resource.content, entryText());
const gitImported = resourceCommand(
  'resource',
  'import-git',
  '--file',
  gitImportSelection,
  '--apply',
  '--digest',
  gitPreview.previewDigest,
);
assert.equal(gitImported.resource.gitSkillSource.commit, packagedGit.v1);
assert.equal(
  gitImported.resource.gitSkillSource.header + gitImported.resource.content,
  entryText(),
);
assert.equal(
  resourceCommand('resource', 'request', gitImportRequestId).result.resource.id,
  gitImported.resource.id,
);
assert.equal(
  await packagedGit.readWorking(),
  'uncommitted working copy is not the selected package',
);

// Collections must use the same installed catalog and task paths, not a
// source-only grouping model.
await mkdir(join(packagedCatalogRoot, 'src'), { recursive: true });
await mkdir(join(packagedCatalogRoot, 'clinx/tasks/change'), { recursive: true });
await writeFile(join(packagedCatalogRoot, 'src/input.txt'), 'Original package fixture\n');
await writeFile(join(packagedCatalogRoot, 'clinx.config.json'), JSON.stringify(fixtureConfig()));
await writeFile(
  join(packagedCatalogRoot, 'clinx/tasks/change/contract.json'),
  JSON.stringify(fixtureContract()),
);
const packagedCollection = (
  await packagedCatalogApi.createProductResource(packagedCatalogRoot, {
    requestId: randomUUID(),
    resource: {
      type: 'collection',
      name: 'Packaged methods',
      collectionMembers: [
        { resourceId: packagedResource.id, useAs: 'method' },
        { resourceId: gitImported.resource.id, useAs: 'method' },
      ],
    },
  })
).resource;
const groupDetail = resourceCommand('resource', 'show', packagedCollection.id);
const groupInputFile = join(temp, 'collection-selection.json');
const groupSelection = {
  connectionId: null,
  collectionId: packagedCollection.id,
  expectedRevision: 1,
  expectedDigest: groupDetail.digest,
};
await writeFile(groupInputFile, JSON.stringify(groupSelection));
const groupResolved = resourceCommand('resource', 'collection', '--file', groupInputFile);
assert.equal(groupResolved.members.length, 2);
const groupUse = {
  id: randomUUID(),
  taskId: 'change',
  selection: groupSelection,
  reason: 'Use exact packaged methods.',
  members: groupResolved.members.map((member) => ({
    snapshotId: randomUUID(),
    resourceId: member.resourceId,
    expectedRevision: member.revision,
    expectedDigest: member.digest,
    useAs: member.useAs,
  })),
};
await writeFile(groupInputFile, JSON.stringify(groupUse));
const groupPreview = resourceCommand('resource', 'collection-use', '--file', groupInputFile);
assert.equal(groupPreview.applied, false);
const groupReceipt = resourceCommand(
  'resource',
  'collection-use',
  '--file',
  groupInputFile,
  '--apply',
  '--digest',
  groupPreview.previewDigest,
);
assert.equal(groupReceipt.state, 'adopted');
assert.equal(groupReceipt.snapshotIds.length, 2);
assert.deepEqual(
  resourceCommand('resource', 'collection-status', groupUse.id).receipt,
  groupReceipt,
);
assert.equal(
  JSON.parse(await readFile(join(packagedCatalogRoot, 'clinx/tasks/change/contract.json'), 'utf8'))
    .context.length,
  2,
);
assert.deepEqual(resourceCommand('skill', 'managed').items, []);

assert.deepEqual(await readFile(packagedCatalogIndex), originalCatalogIndex);
assert.equal(resourceCommand('resource', 'catalog-migrate').state, 'sqlite');

// Explicit private resource learning must work from the installed CLI.
const learningSnapshot = resourceCommand(
  'resource',
  'snapshot',
  groupReceipt.snapshotIds[0],
  '--digest',
  groupPreview.members[0].contentDigest,
  '--task',
  'change',
);
const learningInput = {
  id: randomUUID(),
  taskId: 'change',
  snapshotId: learningSnapshot.id,
  contentDigest: learningSnapshot.contentDigest,
  reportedUse: 'unknown',
  assessment: 'unknown',
  note: 'Independent fixture review; actual invocation is not observed.',
  improvement: 'Clarify the review boundary.',
};
const learningFile = join(temp, 'resource-learning.json');
await writeFile(learningFile, JSON.stringify(learningInput));
const learningPreview = resourceCommand('resource', 'review', '--file', learningFile);
assert.equal(learningPreview.applied, false);
const learningReceipt = resourceCommand(
  'resource',
  'review',
  '--file',
  learningFile,
  '--apply',
  '--digest',
  learningPreview.previewDigest,
);
assert.equal(learningReceipt.record.trust, 'reported-use-not-attested');
assert.equal(
  resourceCommand('resource', 'review-show', learningInput.id, '--task', 'change').digest,
  learningReceipt.digest,
);
const learningBase = resourceCommand('resource', 'show', packagedResource.id);
const learningCandidate = {
  requestId: randomUUID(),
  taskId: 'change',
  reviewId: learningInput.id,
  reviewDigest: learningReceipt.digest,
  resourceId: packagedResource.id,
  expectedRevision: learningBase.resource.revision,
  expectedDigest: learningBase.digest,
  content: learningBase.resource.content + '\n\nReview exact boundary assertions.\n',
};
await writeFile(learningFile, JSON.stringify(learningCandidate));
const learningPlan = resourceCommand('resource', 'improve', '--file', learningFile);
const learned = resourceCommand(
  'resource',
  'improve',
  '--file',
  learningFile,
  '--apply',
  '--digest',
  learningPlan.previewDigest,
);
assert.equal(learned.resource.revision, learningBase.resource.revision + 1);
assert.equal(
  resourceCommand('resource', 'request', learningCandidate.requestId).result.resource.id,
  packagedResource.id,
);
assert.equal(
  resourceCommand(
    'resource',
    'snapshot',
    learningSnapshot.id,
    '--digest',
    learningSnapshot.contentDigest,
    '--task',
    'change',
  ).content,
  learningSnapshot.content,
);

// The optional team entry must work from an installed artifact outside the checkout.
const packagedTeam = join(temp, 'installed-team');
const packagedTeamInput = join(temp, 'team-input.json');
await writeFile(packagedTeamInput, JSON.stringify({ name: 'Installed collaboration fixture' }));
const packagedTeamCreated = JSON.parse(
  run(binary, ['team', 'init', '--root', packagedTeam, '--file', packagedTeamInput], temp),
);
assert.equal(packagedTeamCreated.name, 'Installed collaboration fixture');
const packagedMemberInput = join(temp, 'team-member-input.json');
const packagedCredential = join(temp, 'team-member-credential.json');
await writeFile(
  packagedMemberInput,
  JSON.stringify({ id: 'reviewer', name: 'Installed reviewer', role: 'reviewer' }),
);
const packagedMember = JSON.parse(
  run(
    binary,
    [
      'team',
      'member-add',
      '--root',
      packagedTeam,
      '--file',
      packagedMemberInput,
      '--to',
      packagedCredential,
    ],
    temp,
  ),
);
assert.equal(packagedMember.credentialSaved, true);
assert.equal('credential' in packagedMember, false);
assert.equal(
  JSON.parse(run(binary, ['team', 'member-list', '--root', packagedTeam], temp)).members[0].role,
  'reviewer',
);
const packagedBackup = join(temp, 'installed-team-backup');
const packagedRestore = join(temp, 'installed-team-restored');
const backed = JSON.parse(
  run(binary, ['team', 'backup', '--root', packagedTeam, '--to', packagedBackup], temp),
);
assert.equal(backed.state, 'backed-up');
const reviewedBackup = JSON.parse(
  run(binary, ['team', 'backup-verify', '--root', packagedBackup], temp),
);
assert.equal(reviewedBackup.digest, backed.digest);
const restoredBackup = JSON.parse(
  run(
    binary,
    [
      'team',
      'backup-restore',
      '--root',
      packagedBackup,
      '--to',
      packagedRestore,
      '--apply',
      '--digest',
      reviewedBackup.digest,
    ],
    temp,
  ),
);
assert.equal(restoredBackup.state, 'restored');
assert.equal(restoredBackup.teamId, packagedTeamCreated.id);
assert.deepEqual(
  await readFile(join(packagedRestore, 'team.json')),
  await readFile(join(packagedTeam, 'team.json')),
);
assert.match(run(binary, ['team', 'share', '--help'], temp), /review|Review/);
assert.match(run(binary, ['team', 'share-status', '--help'], temp), /receipt/);
assert.match(run(binary, ['team', 'updates', '--help'], temp), /read-only external observation/);
assert.match(run(binary, ['open', '--help'], temp), /--no-browser/);

// Read a declared but unrun experiment through the installed offline report entry.
const packagedExperiment = join(temp, 'installed-report-input');
await mkdir(packagedExperiment);
await writeFile(
  join(packagedExperiment, 'run-plan.json'),
  JSON.stringify([{ scenario: 'campaign-cross-repo', arm: 'baseline', rep: 1 }]),
);
const packagedReportScript = join(installed, 'evals/benchmark/scripts/report.mjs');
const packagedReport = JSON.parse(
  run(process.execPath, [packagedReportScript, packagedExperiment, '--json'], temp),
);
assert.equal(packagedReport.planned, 1);
assert.equal(packagedReport.records[0].state, 'missing');
assert.equal(packagedReport.summary[0].passRate, null);
const packagedReportHtml = join(temp, 'installed-benchmark.html');
run(
  process.execPath,
  [packagedReportScript, packagedExperiment, '--html', packagedReportHtml, '--locale', 'zh-CN'],
  temp,
);
const packagedReportBytes = await readFile(packagedReportHtml, 'utf8');
assert.match(packagedReportBytes, /未知/);
assert.doesNotMatch(packagedReportBytes, /<script\b/i);
assert.deepEqual(await readdir(packagedExperiment), ['run-plan.json']);

// Run the installed evaluator and its negative controls from outside the checkout.
const benchmarkValidation = run(
  process.execPath,
  [
    join(installed, 'evals/benchmark/scripts/validate-pack.mjs'),
    join(installed, 'evals/benchmark'),
  ],
  temp,
);
assert.match(benchmarkValidation, /PASS:/);
const candidateExample = join(temp, 'candidate-delivery');
const candidateCopy = JSON.parse(
  run(binary, ['example', 'copy', 'candidate-delivery', '--to', candidateExample], temp),
);
assert.equal(candidateCopy.executed, false);
assert.deepEqual((await readdir(candidateExample)).sort(), [
  'README.md',
  'README.zh-CN.md',
  'app',
  'build.mjs',
  'demo.mjs',
  'observe.mjs',
  'test',
]);
const candidateFlow = JSON.parse(run(process.execPath, ['demo.mjs'], candidateExample));
assert.notEqual(candidateFlow.builds.a, candidateFlow.builds.b);
assert.deepEqual(
  candidateFlow.history.map((row) => row.relationship),
  ['matched', 'mismatched', 'mismatched', 'mismatched', 'matched', 'matched', 'mismatched'],
);
assert.deepEqual(
  candidateFlow.history.map((row) => row.businessCheck),
  ['fail', 'fail', 'fail', 'fail', 'pass', 'pass', 'fail'],
);
assert.ok(candidateFlow.history.every((row) => row.acceptance === 'not-evaluated'));
assert.equal(candidateFlow.services, 'stopped');
const candidateFeedback = JSON.parse(
  await readFile(join(candidateFlow.directory, 'feedback.json'), 'utf8'),
);
const candidateSuccessor = JSON.parse(
  await readFile(join(candidateFlow.directory, 'successor.json'), 'utf8'),
);
assert.equal(candidateFeedback.candidate, candidateFlow.builds.a);
assert.equal(candidateSuccessor.predecessor, candidateFlow.builds.a);
assert.equal(candidateSuccessor.candidate, candidateFlow.builds.b);
assert.equal(candidateSuccessor.feedback.id, candidateFeedback.id);
// Reuse the installed example's real B artifacts. Check the packaged CLI's
// explicit target context without claiming its stopped service is available.
const candidateRoot = await realpath(candidateFlow.directory);
const artifactRoot = 'artifacts/' + candidateFlow.builds.b;
const buildManifest = JSON.parse(
  await readFile(join(candidateRoot, artifactRoot, 'manifest.json'), 'utf8'),
);
await writeFile(
  join(candidateRoot, 'clinx.config.json'),
  JSON.stringify({
    version: 1,
    name: 'candidate-context-check',
    sources: [{ id: 'app', path: 'source', inputs: ['app'] }],
    checks: [
      {
        id: 'target-context',
        source: 'app',
        description: 'Check invocation context only',
        command: [
          process.execPath,
          '-e',
          'process.stdout.write(process.env.CLINX_VERIFICATION_CANDIDATE ?? "missing")',
        ],
        reuse: 'run-only',
        result: { format: 'exit-code' },
      },
    ],
  }),
);
await mkdir(join(candidateRoot, 'clinx/tasks/change'), { recursive: true });
await writeFile(
  join(candidateRoot, 'clinx/tasks/change/contract.json'),
  JSON.stringify({
    version: 1,
    id: 'change',
    title: 'Review the recorded page',
    outcome: 'Check exact invocation context',
    sources: ['app'],
    scope: ['Original example'],
    mode: 'implementation',
    defaultClaim: 'local',
    claims: ['local'],
    obligations: [
      {
        id: 'context',
        description: 'Check target context',
        claims: ['local'],
        checks: ['target-context'],
      },
    ],
  }),
);
const declaredCandidate = {
  version: 1,
  id: randomUUID(),
  title: 'Built example page',
  producer: {
    kind: 'external',
    identity: 'installed-example',
    description: 'Original local example build',
  },
  components: [
    {
      id: 'web',
      title: 'Browser page',
      build: {
        identity: buildManifest.id,
        inputs: [
          {
            source: 'app',
            scope: 'Built web sources',
            files: Object.entries(buildManifest.components.web.files).map(([path, sha256]) => ({
              path: 'app/' + path,
              sha256,
            })),
          },
        ],
        configuration: [],
        records: ['build'],
      },
      artifacts: ['page'],
      dependsOn: [],
    },
  ],
  originals: [
    { id: 'build', path: artifactRoot + '/manifest.json', description: 'Original build manifest' },
    {
      id: 'page',
      path: artifactRoot + '/web/index.html',
      description: 'Actual built page',
      expectedSha256: buildManifest.files['web/index.html'],
    },
  ],
  artifacts: [{ id: 'page', kind: 'local', original: 'page' }],
  entries: [],
  limitations: ['The example service has stopped; this is an invocation-context check.'],
};
const candidateInputPath = join(candidateRoot, 'candidate-input.json');
await writeFile(candidateInputPath, JSON.stringify(declaredCandidate));
const addedCandidate = JSON.parse(
  run(
    binary,
    ['candidate', 'add', 'change', '--root', candidateRoot, '--file', candidateInputPath],
    temp,
  ),
);
const selectedCandidate = { id: addedCandidate.id, digest: addedCandidate.digest };
const boundAttempt = spawnSync(
  binary,
  [
    'verify',
    'change',
    '--root',
    candidateRoot,
    '--run',
    '--candidate',
    JSON.stringify(selectedCandidate),
    '--json',
  ],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(boundAttempt.status, 2, boundAttempt.stderr || boundAttempt.stdout);
const boundRun = JSON.parse(boundAttempt.stdout);
assert.equal(boundRun.verdict.checks[0].observation, 'pass');
assert.equal(boundRun.verdict.checks[0].candidateTarget.relation, 'unknown');
const boundReceipt = JSON.parse(await readFile(join(candidateRoot, boundRun.receipt), 'utf8'));
assert.deepEqual(boundReceipt.candidate, {
  selection: selectedCandidate,
  archiveState: 'unchanged',
});
assert.deepEqual(
  JSON.parse(
    await readFile(join(candidateRoot, dirname(boundRun.receipt), 'target-context.stdout'), 'utf8'),
  ),
  selectedCandidate,
);
const rejectedCandidate = spawnSync(
  binary,
  [
    'verify',
    'change',
    '--root',
    candidateRoot,
    '--run',
    '--candidate',
    JSON.stringify({ ...selectedCandidate, digest: '0'.repeat(64) }),
    '--json',
  ],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(rejectedCandidate.status, 3, rejectedCandidate.stderr);
assert.equal((await readdir(join(candidateRoot, '.clinx/runs'))).length, 1);
const historicalCandidate = spawnSync(
  binary,
  ['reconcile', 'change', '--root', candidateRoot, '--receipt', boundRun.receipt, '--json'],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(historicalCandidate.status, 2, historicalCandidate.stderr);
assert.equal(JSON.parse(historicalCandidate.stdout).verdict.runtimeEvidence.state, 'historical');
const platformExample = join(temp, 'platform-observation');
run(binary, ['example', 'copy', 'platform-observation', '--to', platformExample], temp);
const platformLocal = JSON.parse(
  run(binary, ['verify', 'observe-job', '--root', platformExample, '--run'], temp),
);
assert.equal(platformLocal.verdict.decision, 'supported');
const platformObservations = run(process.execPath, ['demo.mjs'], platformExample)
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
assert.deepEqual(
  platformObservations.map((r) => r.outcome),
  ['inconclusive', 'fail', 'pass'],
);
const pinnedInput = JSON.parse(await readFile(platformObservations[0].attachment, 'utf8'));
const pinnedPath = join(platformExample, pinnedInput.artifacts[0].path);
const reviewedBytes = await readFile(pinnedPath);
assert.equal(
  pinnedInput.artifacts[0].expectedSha256,
  createHash('sha256').update(reviewedBytes).digest('hex'),
);
await writeFile(pinnedPath, '{"job":{"id":"different-operation"}}');
const rejectedPin = spawnSync(
  binary,
  [
    'evidence',
    'attach',
    'observe-job',
    '--root',
    platformExample,
    '--file',
    platformObservations[0].attachment,
    '--json',
  ],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(rejectedPin.status, 3);
assert.match(rejectedPin.stderr + rejectedPin.stdout, /reviewed SHA-256/);
assert.equal(
  JSON.parse(run(binary, ['evidence', 'list', 'observe-job', '--root', platformExample], temp))
    .records.length,
  0,
);
await writeFile(pinnedPath, reviewedBytes);
for (const observation of platformObservations)
  run(
    binary,
    [
      'evidence',
      'attach',
      'observe-job',
      '--root',
      platformExample,
      '--file',
      observation.attachment,
    ],
    temp,
  );
const platformContext = JSON.parse(
  run(binary, ['context', 'observe-job', '--root', platformExample], temp),
);
assert.equal(platformContext.evidence.records.length, 3);
assert.equal(platformContext.evidence.integrity, 'not-checked');
assert.ok(platformContext.evidence.records.some((r) => r.observation.outcome === 'fail'));
const platformMetrics = JSON.parse(
  run(binary, ['metrics', 'observe-job', '--root', platformExample], temp),
);
assert.equal(platformMetrics.events.measurement, 'not-observed');
assert.equal(platformMetrics.events.phases.understand.recordedDurationSumMs, null);
assert.equal(platformMetrics.outcomes.receipts.runs, 1);
assert.equal(platformMetrics.outcomes.evidence.records, 3);
assert.equal(platformMetrics.outcomes.evidence.fail, 1);
assert.equal(platformMetrics.applicability, 'not-checked');
assert.equal(platformMetrics.activity.state, 'disabled');
assert.equal(platformMetrics.activity.selectedArchives, null);
const ledgerRoot = await mkdtemp(join(temp, 'activity-'));
const ledgerSettings = join(temp, 'activity-settings.json');
await writeFile(ledgerSettings, JSON.stringify({ enabled: true, retentionDays: 30 }));
const ledgerPreview = JSON.parse(
  run(binary, ['activity', 'configure', '--root', ledgerRoot, '--file', ledgerSettings], temp),
);
assert.equal(ledgerPreview.applied, false);
const ledgerApplied = JSON.parse(
  run(
    binary,
    [
      'activity',
      'configure',
      '--root',
      ledgerRoot,
      '--file',
      ledgerSettings,
      '--apply',
      '--digest',
      ledgerPreview.previewDigest,
    ],
    temp,
  ),
);
assert.equal(ledgerApplied.applied, true);
const ledgerStatus = JSON.parse(run(binary, ['activity', 'status', '--root', ledgerRoot], temp));
assert.equal(ledgerStatus.state, 'enabled');
assert.equal(ledgerStatus.selectedArchives, 0);
assert.equal(ledgerStatus.causalImpact, 'not-established');
assert.ok(!JSON.stringify(platformMetrics).includes(platformExample));
const metricsChinese = spawnSync(binary, ['metrics', '--root', temp, '--locale', 'zh-CN'], {
  cwd: temp,
  encoding: 'utf8',
  timeout: 30000,
});
assert.equal(metricsChinese.status, 0, metricsChinese.stderr);
assert.match(metricsChinese.stdout, /本地活动记录/);
assert.match(metricsChinese.stdout, /未观测/);
const platformIntegration = spawnSync(
  binary,
  ['verify', 'observe-job', '--root', platformExample, '--claim', 'integration', '--run', '--json'],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(
  platformIntegration.status,
  2,
  platformIntegration.stderr || String(platformIntegration.error),
);
assert.equal(JSON.parse(platformIntegration.stdout).verdict.decision, 'unresolved');
for (const file of pack.files) await assertPublicFile(join(installed, file.path), file.path);
const copyPackagedExample = async (name) => {
  const dir = await mkdtemp(join(tmpdir(), `clinx-package-${name}-`));
  await cp(join(installed, 'examples', name), dir, { recursive: true });
  return dir;
};
const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
const assertLockedRuntime = async (packageRoot) => {
  const lock = JSON.parse(await readFile(join(packageRoot, 'npm-shrinkwrap.json'), 'utf8'));
  assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
  const resolveInstalled = async (from, name) => {
    const require = createRequire(join(from, 'package.json'));
    for (const base of require.resolve.paths(name) ?? []) {
      const directory = join(base, name);
      try {
        const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
        return { directory, metadata };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    throw new Error(`Missing installed runtime dependency: ${name}`);
  };
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev) continue;
    const boundary = path.lastIndexOf('node_modules/');
    const name = path.slice(boundary + 'node_modules/'.length);
    // Inspect npm's installed metadata without importing dependencies or requiring
    // a package.json subpath export (libraries need not expose that subpath).
    const actual = await resolveInstalled(join(packageRoot, path.slice(0, boundary)), name);
    assert.equal(
      actual.metadata.version,
      entry.version,
      `Installed version differs from release lock: ${name}`,
    );
    // A correct top-level version must not hide a different nested dependency
    // selected by the package that actually consumes it.
    for (const dependency of Object.keys(actual.metadata.dependencies ?? {})) {
      const consumed = await resolveInstalled(actual.directory, dependency);
      assert.equal(
        consumed.metadata.version,
        lock.packages[`node_modules/${dependency}`]?.version,
        `Consumed dependency differs from release lock: ${name} -> ${dependency}`,
      );
    }
  }
};
await assertLockedRuntime(installed);
assert.equal(run(binary, ['--version'], temp).trim(), manifest.version);
assert.equal(manifest.exports['.'], undefined);
assert.ok(!pack.files.some((f) => /^dist\/index\./.test(f.path)));
for (const file of pack.files.filter((f) => /^dist\/.*\.js$/.test(f.path))) {
  assert.ok(
    pack.files.some((f) => f.path === `${file.path}.map`),
    `Missing source map: ${file.path}`,
  );
  const mapPath = join(installed, `${file.path}.map`);
  const map = JSON.parse(await readFile(mapPath, 'utf8'));
  for (const source of map.sources) {
    const sourcePath = resolve(dirname(mapPath), map.sourceRoot ?? '', source);
    const packagePath = relative(installed, sourcePath);
    assert.ok(
      packagePath && !isAbsolute(packagePath) && !packagePath.split(/[\\/]/).includes('..'),
      `Source map must reference a packaged source: ${file.path}`,
    );
    await readFile(sourcePath);
  }
}
const fixture = await copyPackagedExample('node-picker');
const verified = JSON.parse(
  run(binary, ['--root', fixture, 'verify', 'eligible-picker', '--run'], temp),
);
assert.equal(verified.verdict.decision, 'supported');
const deliveryView = JSON.parse(
  run(
    binary,
    [
      'delivery',
      'eligible-picker',
      '--root',
      fixture,
      '--receipt',
      verified.receipt,
      '--to',
      join(temp, 'delivery.html'),
      '--locale',
      'zh-CN',
    ],
    temp,
  ),
);
assert.equal(deliveryView.delivery.receipt.verdict.decision, 'supported');
assert.match(await readFile(deliveryView.exported, 'utf8'), /<html lang="zh-CN">/);
const multi = await copyPackagedExample('multi-source');
const workspace = join(multi, 'workspace');
const coordinated = JSON.parse(
  run(binary, ['verify', 'visible-notices', '--root', workspace, '--run'], temp),
);
assert.equal(coordinated.verdict.decision, 'supported');
const resumed = JSON.parse(run(binary, ['context', 'visible-notices', '--root', workspace], temp));
assert.equal(resumed.focus, 'build');
assert.equal(resumed.index[0].source, 'service');
assert.equal(resumed.index[0].available, true);
assert.equal(
  resumed.index.some((item) => item.path === 'knowledge/system-map.md'),
  false,
);
const discovered = JSON.parse(
  run(binary, ['context', 'visible-notices', '--focus', 'discover', '--root', workspace], temp),
);
assert.equal(discovered.focus, 'discover');
assert.equal(
  discovered.index.find((item) => item.path === 'knowledge/system-map.md').available,
  true,
);
assert.equal(
  JSON.parse(
    run(
      binary,
      ['reconcile', 'visible-notices', '--root', workspace, '--receipt', coordinated.receipt],
      temp,
    ),
  ).verdict.decision,
  'supported',
);
const fullstack = await copyPackagedExample('reading-list');
const inspection = JSON.parse(run(binary, ['inspect', '--root', fullstack], temp));
assert.equal(inspection.executed, false);
assert.ok(inspection.candidates.some((c) => c.command.join(' ') === 'npm run start'));
const product = JSON.parse(
  run(binary, ['verify', 'reading-list', '--root', fullstack, '--run'], temp),
);
assert.equal(product.verdict.decision, 'supported');
const selectedVerification = {
  receipt: product.receipt,
  claim: product.verdict.claim,
  digest: createHash('sha256')
    .update(await readFile(join(fullstack, product.receipt)))
    .digest('hex'),
};
const verificationHandoff = JSON.parse(
  run(
    binary,
    [
      'task',
      'handoff',
      'reading-list',
      '--root',
      fullstack,
      '--verification',
      JSON.stringify(selectedVerification),
    ],
    temp,
  ),
);
assert.deepEqual(verificationHandoff.selectedVerification, selectedVerification);
assert.equal(verificationHandoff.snapshot.selectedVerification.verdict.decision, 'supported');
const verificationContinuation = JSON.parse(
  run(
    binary,
    [
      'task',
      'continue',
      'reading-list',
      '--root',
      fullstack,
      '--host',
      'codex',
      '--session',
      '12345678-1234-4234-8234-123456789abc',
      '--verification',
      JSON.stringify(selectedVerification),
    ],
    temp,
  ),
);
assert.deepEqual(verificationContinuation.input.verification, selectedVerification);
assert.ok(verificationContinuation.argv.includes('--verification'));

const observation = join(temp, 'observation.json');
const task = JSON.parse(
  await readFile(join(fullstack, 'clinx/tasks/reading-list/contract.json'), 'utf8'),
);
await writeFile(
  observation,
  JSON.stringify({
    obligations: [task.obligations[0].id],
    observedAt: new Date().toISOString(),
    observer: 'package smoke test',
    method: 'tool',
    target: {
      identity: 'isolated package installation',
      revision: 'local package fixture',
      environment: 'isolated package test',
      dataIdentity: 'local-verification-receipt',
    },
    outcome: 'inconclusive',
    summary: 'Packaging-only attachment, not browser verification',
    artifacts: [
      {
        path: product.receipt,
        description: 'Actual local verification receipt',
      },
    ],
    limitations: ['Not an independent attestation or real-target observation'],
  }),
);
run(
  binary,
  ['evidence', 'attach', 'reading-list', '--root', fullstack, '--file', observation],
  temp,
);
const attachments = JSON.parse(
  run(binary, ['evidence', 'list', 'reading-list', '--root', fullstack], temp),
);
assert.equal(attachments.records[0].integrity, 'intact');
assert.equal(attachments.records[0].localBinding, 'matches');
assert.deepEqual(attachments.records[0].bindingChanges, []);
assert.equal(attachments.records[0].record.observation.target.environment, 'isolated package test');
assert.equal(
  attachments.records[0].record.observation.target.dataIdentity,
  'local-verification-receipt',
);
const feedbackInput = join(temp, 'feedback-input.json');
await writeFile(
  feedbackInput,
  JSON.stringify({
    id: 'package-feedback',
    title: 'Exercise retained feedback from the installed CLI',
    reportedAt: new Date().toISOString(),
    reporter: 'Package smoke test',
    target: {
      identity: 'isolated synthetic fixture',
      revision: 'packaged example',
      environment: 'isolated package test',
      dataIdentity: 'synthetic-feedback-case',
    },
    expected: 'Feedback stays attached to the original task',
    actual: 'Synthetic workflow probe, not a product defect',
    steps: ['Capture this report', 'Run local verification', 'Inspect the same report'],
    references: [
      {
        kind: 'receipt',
        path: product.receipt,
        sha256: createHash('sha256')
          .update(await readFile(join(fullstack, product.receipt)))
          .digest('hex'),
      },
    ],
  }),
);
const feedbackAdded = JSON.parse(
  run(
    binary,
    ['feedback', 'add', 'reading-list', '--root', fullstack, '--file', feedbackInput],
    temp,
  ),
);
assert.equal(feedbackAdded.sequence, 1);
assert.equal(feedbackAdded.record.event.report.target.environment, 'isolated package test');
assert.equal(feedbackAdded.record.event.report.target.dataIdentity, 'synthetic-feedback-case');
assert.equal(feedbackAdded.record.links[0].reference.sha256, feedbackAdded.record.links[0].sha256);
assert.equal(
  JSON.parse(run(binary, ['context', 'reading-list', '--root', fullstack], temp)).feedback
    .records[0].recordedState,
  'open',
);
await writeFile(
  feedbackInput,
  JSON.stringify({
    expectedSequence: 1,
    state: 'resolved',
    actor: 'Package smoke test',
    summary: 'Inspected this synthetic feedback round trip; does not certify browser behavior',
    references: [{ kind: 'receipt', path: product.receipt }],
  }),
);
const feedbackUpdated = JSON.parse(
  run(
    binary,
    [
      'feedback',
      'update',
      'reading-list',
      '--root',
      fullstack,
      '--record',
      'package-feedback',
      '--file',
      feedbackInput,
    ],
    temp,
  ),
);
assert.equal(feedbackUpdated.sequence, 2);
const feedbackHistory = JSON.parse(
  run(
    binary,
    ['feedback', 'list', 'reading-list', '--root', fullstack, '--record', 'package-feedback'],
    temp,
  ),
);
assert.equal(feedbackHistory.integrity, 'consistent');
assert.equal(feedbackHistory.events.length, 2);
assert.equal(feedbackHistory.references[0].supportsResolution, true);
assert.equal(
  feedbackHistory.latestEventSha256,
  createHash('sha256')
    .update(
      await readFile(
        join(fullstack, '.clinx/feedback/reading-list/package-feedback/00000002.json'),
      ),
    )
    .digest('hex'),
);
const reviewedFeedbackSelection = {
  sequence: feedbackHistory.latest.sequence,
  digest: feedbackHistory.latestEventSha256,
};
const continuation = JSON.parse(
  run(
    binary,
    [
      'feedback',
      'handoff',
      'reading-list',
      '--root',
      fullstack,
      '--record',
      'package-feedback',
      '--locale',
      'zh-CN',
    ],
    temp,
  ),
);
assert.equal(continuation.workspace, await realpath(fullstack));
assert.equal(continuation.taskId, 'reading-list');
assert.equal(continuation.sequence, 2);
assert.equal(continuation.content, 'inline');
assert.match(continuation.markdown, /继续处理原任务反馈/);
assert.match(continuation.markdown, /Exercise retained feedback/);
const selectedTaskContinuation = JSON.parse(
  run(
    binary,
    ['task', 'handoff', 'reading-list', '--root', fullstack, '--feedback', 'package-feedback'],
    temp,
  ),
);
assert.equal(selectedTaskContinuation.selectedFeedback.id, 'package-feedback');
assert.equal(selectedTaskContinuation.selectedFeedback.sequence, 2);
assert.equal(selectedTaskContinuation.snapshot.selectedFeedback.recordedState, 'resolved');
const pinnedTaskContinuation = JSON.parse(
  run(
    binary,
    [
      'task',
      'handoff',
      'reading-list',
      '--root',
      fullstack,
      '--feedback',
      'package-feedback',
      '--feedback-selection',
      JSON.stringify(reviewedFeedbackSelection),
    ],
    temp,
  ),
);
assert.deepEqual(
  pinnedTaskContinuation.selectedFeedback,
  selectedTaskContinuation.selectedFeedback,
);
const pinnedNativePreview = JSON.parse(
  run(
    binary,
    [
      'task',
      'continue',
      'reading-list',
      '--root',
      fullstack,
      '--host',
      'codex',
      '--session',
      '12345678-1234-4234-8234-123456789abc',
      '--feedback',
      'package-feedback',
      '--feedback-selection',
      JSON.stringify(reviewedFeedbackSelection),
    ],
    temp,
  ),
);
assert.deepEqual(pinnedNativePreview.input.feedbackSelection, reviewedFeedbackSelection);
assert.deepEqual(
  JSON.parse(
    pinnedNativePreview.argv[pinnedNativePreview.argv.indexOf('--feedback-selection') + 1],
  ),
  reviewedFeedbackSelection,
);
const selectedScenarioContinuation = JSON.parse(
  run(
    binary,
    ['task', 'handoff', 'reading-list', '--root', fullstack, '--scenario', 'persist-and-authorize'],
    temp,
  ),
);
assert.equal(selectedScenarioContinuation.selectedScenario.id, 'persist-and-authorize');
assert.equal(
  selectedScenarioContinuation.snapshot.selectedScenario.scenario.id,
  'persist-and-authorize',
);
const selectedScenarioPreview = JSON.parse(
  run(
    binary,
    [
      'task',
      'continue',
      'reading-list',
      '--root',
      fullstack,
      '--host',
      'claude',
      '--session',
      '12345678-1234-4234-8234-123456789abc',
      '--scenario',
      'persist-and-authorize',
    ],
    temp,
  ),
);
assert.equal(selectedScenarioPreview.input.scenario, 'persist-and-authorize');
assert.ok(selectedScenarioPreview.argv.includes('--scenario'));

// Exercise the shipped server through its installed executable, outside the checkout.
const reviewProcess = spawn(
  binary,
  [
    'review',
    'reading-list',
    '--root',
    fullstack,
    '--receipt',
    product.receipt,
    '--allow-feedback',
    '--json',
  ],
  { cwd: temp, stdio: ['ignore', 'pipe', 'pipe'] },
);
const reviewClosed = once(reviewProcess, 'exit');
let reviewError = '';
reviewProcess.stderr.on('data', (chunk) => {
  reviewError += chunk;
});
try {
  const startup = await new Promise((resolve, reject) => {
    let output = '';
    const timeout = setTimeout(
      () => reject(new Error('Review startup timed out: ' + reviewError)),
      15000,
    );
    reviewProcess.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    reviewProcess.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('Review exited: ' + reviewError));
    });
    reviewProcess.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timeout);
        resolve(JSON.parse(output.split('\n')[0]));
      }
    });
  });
  const url = new URL(startup.url);
  assert.equal(startup.localOnly, true);
  assert.equal(url.hostname, '127.0.0.1');
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
    Origin: url.origin,
    'Content-Type': 'application/json',
  };
  const workResponse = await fetch(url.origin + '/work');
  assert.equal(workResponse.status, 200);
  const workHtml = await workResponse.text();
  assert.ok(
    workHtml.includes('id="host-task-title"'),
    'Installed work entry keeps the native task page',
  );
  assert.ok(
    workHtml.includes('id="host-connection-needed"'),
    'Installed work entry offers connection guidance',
  );
  assert.ok(
    !workHtml.includes('id="continue-task"'),
    'Portable continuation remains an explicit route',
  );
  const nativeStateResponse = await fetch(url.origin + '/api/host-turns', { headers });
  assert.equal(nativeStateResponse.status, 200);
  const nativeState = await nativeStateResponse.json();
  assert.equal(nativeState.enabled, false);
  assert.deepEqual(nativeState.connection.authentication, { state: 'unknown', checkedAt: null });
  const portableResponse = await fetch(url.origin + '/continuation');
  assert.equal(portableResponse.status, 200);
  assert.ok((await portableResponse.text()).includes('id="continue-task"'));
  const workPrimary = workHtml.match(/<nav class="wb-primary-nav"[^>]*>([\s\S]*?)<\/nav>/)?.[1];
  assert.ok(workPrimary, 'The installed page retains the current-work navigation');
  const workPrimaryLinks = workPrimary.match(/<a\b[^>]*>[\s\S]*?<\/a>/g) ?? [];
  assert.equal(workPrimaryLinks.length, 1, 'The installed work has one primary entry');
  assert.match(workPrimaryLinks[0], /\bid="wb-task-current"/);
  assert.match(workPrimaryLinks[0], /\bhref="\/"/);
  assert.match(workPrimaryLinks[0], /\baria-current="page"/);
  assert.match(workPrimaryLinks[0], /\bdata-work-entry-base=""/);
  const workDetails = workHtml.match(
    /<details\b[^>]*data-nav-group="delivery-details"[^>]*>([\s\S]*?)<\/details>/,
  )?.[1];
  assert.ok(workDetails, 'The installed execution route remains available in the tools');
  assert.match(workDetails, /<a\b[^>]*href="\/work"[^>]*>/);
  const response = await fetch(url.origin + '/api/delivery', { headers });
  assert.equal(response.status, 200);
  const selectedView = await response.json();
  assert.equal(selectedView.delivery.receipt.verdict.decision, 'supported');
  assert.equal(selectedView.overview.decision, 'supported');
  assert.equal(selectedView.overview.selectedClaim, selectedView.delivery.claim);
  assert.equal(selectedView.overview.plan.selected, selectedView.delivery.obligations.length);
  assert.deepEqual(selectedView.overview.capabilities, {
    workItems: true,
    hostTurns: false,
    taskWrites: false,
    checks: false,
    attachments: false,
    feedback: true,
  });
  const receiptFileQuery = new URLSearchParams({ receipt: selectedView.delivery.receipt.path });
  const filesResponse = await fetch(url.origin + '/api/receipt-artifacts?' + receiptFileQuery, {
    headers,
  });
  assert.equal(filesResponse.status, 200);
  const filesIndex = await filesResponse.json();
  assert.equal(filesIndex.applicability, 'not-checked');
  receiptFileQuery.set('digest', filesIndex.receiptDigest);
  const savedOutput = await fetch(url.origin + '/api/receipt-artifacts/0/0?' + receiptFileQuery, {
    headers,
  });
  assert.equal(savedOutput.status, 200);
  assert.match(savedOutput.headers.get('content-disposition'), /attachment/);
  assert.equal(savedOutput.headers.get('x-clinx-preview-truncated'), 'false');
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await savedOutput.arrayBuffer()))
      .digest('hex'),
    filesIndex.checks[0].artifacts[0].sha256,
  );
  const outputPreview = await fetch(
    url.origin + '/api/receipt-artifacts/0/0?' + receiptFileQuery + '&preview=1',
    { headers },
  );
  assert.equal(outputPreview.status, 200);
  const previewBytes = await outputPreview.arrayBuffer();
  const retainedBytes = Number(outputPreview.headers.get('x-clinx-artifact-bytes'));
  assert.equal(previewBytes.byteLength, Math.min(retainedBytes, 65536));
  assert.equal(
    outputPreview.headers.get('x-clinx-preview-truncated'),
    String(retainedBytes > 65536),
  );
  const junitNavigation = await fetch(
    url.origin + '/api/receipt-artifacts/0/0?' + receiptFileQuery + '&junit=1',
    { headers },
  );
  assert.equal(junitNavigation.status, 200);
  const junitView = await junitNavigation.json();
  assert.ok(junitView.summary.total > 0);
  assert.equal(junitView.summary.failed, 0);
  assert.deepEqual(junitView.cases, []);
  assert.equal(junitView.verdict, undefined);
  const handoffResponse = await fetch(
    url.origin + '/api/feedback/package-feedback/handoff?sequence=2',
    { headers },
  );
  assert.equal(handoffResponse.status, 200);
  assert.equal((await handoffResponse.json()).latestEventSha256, continuation.latestEventSha256);
  const taskIdentityResponse = await fetch(url.origin + '/api/task-identity', { headers });
  assert.equal(taskIdentityResponse.status, 200);
  assert.deepEqual(await taskIdentityResponse.json(), {
    kind: 'clinx-task-identity',
    taskId: 'reading-list',
  });
  assert.equal((await fetch(url.origin + '/api/task-identity')).status, 401);
  const feedbackHandoffQuery = new URLSearchParams({
    sequence: String(reviewedFeedbackSelection.sequence),
    digest: reviewedFeedbackSelection.digest,
  });
  const pinnedHandoffResponse = await fetch(
    url.origin + '/api/feedback/package-feedback/handoff?' + feedbackHandoffQuery,
    { headers },
  );
  assert.equal(pinnedHandoffResponse.status, 200);
  assert.equal(
    (await pinnedHandoffResponse.json()).latestEventSha256,
    reviewedFeedbackSelection.digest,
  );
  const changedHandoffQuery = new URLSearchParams(feedbackHandoffQuery);
  changedHandoffQuery.set('digest', 'f'.repeat(64));
  assert.equal(
    (
      await fetch(url.origin + '/api/feedback/package-feedback/handoff?' + changedHandoffQuery, {
        headers,
      })
    ).status,
    409,
  );
  const pinnedFeedbackQuery = new URLSearchParams({
    feedback: 'package-feedback',
    feedbackSelection: JSON.stringify(reviewedFeedbackSelection),
  });
  const pinnedResponse = await fetch(url.origin + '/api/continuation?' + pinnedFeedbackQuery, {
    headers,
  });
  assert.equal(pinnedResponse.status, 200);
  assert.equal(
    (await pinnedResponse.json()).selectedFeedback.latestEventSha256,
    reviewedFeedbackSelection.digest,
  );
  const appended = await fetch(url.origin + '/api/feedback/package-feedback', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      expectedSequence: 2,
      state: 'open',
      actor: 'Package test',
      summary: 'Reopen the synthetic report through the installed browser API',
      next: 'Inspect the stated consumer behavior',
      references: [],
    }),
  });
  assert.equal(appended.status, 200);
  assert.equal((await appended.json()).sequence, 3);
  const staleFeedbackResponse = await fetch(
    url.origin + '/api/continuation?' + pinnedFeedbackQuery,
    { headers },
  );
  assert.equal(staleFeedbackResponse.status, 409);
  assert.match((await staleFeedbackResponse.json()).error, /[Ff]eedback.*changed/);
  const staleFeedbackCli = spawnSync(
    binary,
    [
      'task',
      'handoff',
      'reading-list',
      '--root',
      fullstack,
      '--feedback',
      'package-feedback',
      '--feedback-selection',
      JSON.stringify(reviewedFeedbackSelection),
      '--json',
    ],
    { cwd: temp, encoding: 'utf8', timeout: 120000 },
  );
  assert.equal(staleFeedbackCli.status, 3);
  assert.match(staleFeedbackCli.stderr + staleFeedbackCli.stdout, /[Ff]eedback.*changed/);
  assert.equal(
    (await fetch(url.origin + '/api/feedback/package-feedback/handoff?sequence=2', { headers }))
      .status,
    409,
  );
  reviewProcess.kill('SIGTERM');
  assert.deepEqual(await reviewClosed, [0, null]);
  await assert.rejects(fetch(url.origin));
} finally {
  if (reviewProcess.exitCode === null && reviewProcess.signalCode === null)
    reviewProcess.kill('SIGKILL');
}
// The installed workspace entry must select tasks in-page and retain their scope.
const browserProcess = spawn(
  binary,
  ['open', '--root', fullstack, '--allow-checks', '--no-browser', '--json'],
  { cwd: temp, stdio: ['ignore', 'pipe', 'pipe'] },
);
const browserClosed = once(browserProcess, 'exit');
try {
  const startup = await new Promise((resolve, reject) => {
    let output = '',
      errors = '';
    const timeout = setTimeout(
      () => reject(new Error('Workspace review startup timed out: ' + errors)),
      15000,
    );
    browserProcess.stderr.on('data', (chunk) => {
      errors += chunk;
    });
    browserProcess.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    browserProcess.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('Workspace review exited: ' + errors));
    });
    browserProcess.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timeout);
        resolve(JSON.parse(output.split('\n')[0]));
      }
    });
  });
  assert.equal(startup.taskId, null);
  assert.equal(startup.mode, 'workbench');
  assert.equal(startup.allowFeedback, true);
  const url = new URL(startup.url),
    headers = {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
      Origin: url.origin,
      'Content-Type': 'application/json',
    };
  const page = await fetch(url.origin + '/api/tasks?limit=1', { headers });
  assert.equal(page.status, 200);
  assert.equal((await page.json()).tasks[0].id, 'reading-list');
  assert.equal((await fetch(url.origin + '/api/access')).status, 401);
  const browserAccess = await fetch(url.origin + '/api/access', { headers });
  assert.equal(browserAccess.status, 200);
  assert.deepEqual(await browserAccess.json(), { connected: true });
  const browserShell = await (await fetch(url.origin + '/tasks/reading-list/')).text();
  assert.match(browserShell, /wb-browser-access/);
  assert.match(browserShell, /wb-access-copy/);
  assert.ok(!browserShell.includes(new URLSearchParams(url.hash.slice(1)).get('token')));
  const searched = await (
    await fetch(url.origin + '/api/tasks?q=reading-list', { headers })
  ).json();
  assert.equal(searched.tasks[0].id, 'reading-list');
  assert.equal(searched.search.query, 'reading-list');
  assert.equal(searched.search.unreadable, 0);
  assert.equal(searched.nextAfter, null);
  const queue = await (
    await fetch(url.origin + '/api/tasks?state=unknown&q=reading-list', { headers })
  ).json();
  assert.equal(queue.search.state, 'unknown');
  assert.equal(queue.search.query, 'reading-list');
  assert.deepEqual(
    queue.tasks.map((task) => task.id),
    searched.tasks.filter((task) => !task.checkpoint && !task.issues.length).map((task) => task.id),
  );
  assert.ok(queue.tasks.every((task) => task.checkpoint === null && task.issues.length === 0));
  assert.equal((await fetch(url.origin + '/api/tasks?state=complete', { headers })).status, 400);
  const productResponse = await fetch(url.origin + '/app/projects?view=active');
  assert.equal(productResponse.status, 200);
  const productShell = await productResponse.text();
  assert.match(productShell, /data-mode="local"/);
  assert.match(productShell, /\/product-assets\/app\.js/);
  assert.match(productShell, /\/product-assets\/style\.css/);
  assert.match(productResponse.headers.get('content-security-policy'), /script-src 'self'/);
  assert.doesNotMatch(productResponse.headers.get('content-security-policy'), /'unsafe-inline'/);
  assert.ok(!productShell.includes(headers.Authorization.slice('Bearer '.length)));
  const rootProduct = await (await fetch(url.origin)).text();
  assert.match(rootProduct, /data-mode="local"/);
  const installedAssets = new Set();
  const pendingAssets = ['/product-assets/app.js', '/product-assets/style.css'];
  while (pendingAssets.length) {
    const path = pendingAssets.shift();
    if (installedAssets.has(path)) continue;
    installedAssets.add(path);
    assert.ok(installedAssets.size <= 64, 'Unexpected product module graph size');
    const assetResponse = await fetch(url.origin + path);
    assert.equal(assetResponse.status, 200, 'Installed product asset: ' + path);
    assert.match(
      assetResponse.headers.get('content-type'),
      path.endsWith('.css') ? /text\/css/ : /javascript/,
    );
    const source = await assetResponse.text();
    assert.ok(source.length > 0);
    if (path.endsWith('.js')) {
      for (const match of source.matchAll(/(?:from\s*|import\s*)['"](\.\/[^'"]+\.js)['"]/g)) {
        const dependency = new URL(match[1], url.origin + path);
        assert.equal(dependency.origin, url.origin);
        assert.ok(dependency.pathname.startsWith('/product-assets/'));
        pendingAssets.push(dependency.pathname);
      }
    }
  }
  assert.equal((await fetch(url.origin + '/api/product/catalog')).status, 401);
  const installedCatalog = await fetch(url.origin + '/api/product/catalog', { headers });
  assert.equal(installedCatalog.status, 200);
  assert.ok(Array.isArray((await installedCatalog.json()).projects));
  const workspaceShell = await (await fetch(url.origin + '/legacy')).text();
  assert.match(workspaceShell, /id="workflow"/);
  assert.match(workspaceShell, /data-capability="--allow-feedback" data-enabled="true"/);
  assert.match(workspaceShell, /data-capability="--allow-check-writes" data-enabled="true"/);
  assert.ok(!workspaceShell.includes(headers.Authorization.slice('Bearer '.length)));

  const progressRead = await (
    await fetch(url.origin + '/tasks/reading-list/api/progress', { headers })
  ).json();
  assert.equal(progressRead.allowTaskWrites, true);
  const progressRequest = {
    expectedSequence: progressRead.expectedSequence,
    expectedPreviousDigest: progressRead.expectedPreviousDigest,
    expectedBindingDigest: progressRead.expectedBindingDigest,
    note: {
      focus: 'verify',
      state: 'handoff',
      summary: 'Review prepared in the installed workbench',
      next: 'Inspect the maintained checks',
      blockers: [],
    },
  };
  const saveProgress = () =>
    fetch(url.origin + '/tasks/reading-list/api/progress', {
      method: 'POST',
      headers,
      body: JSON.stringify(progressRequest),
    });
  const progressSaved = await saveProgress();
  assert.equal(progressSaved.status, 200);
  assert.equal((await progressSaved.json()).alreadyRecorded, false);
  assert.equal((await (await saveProgress()).json()).alreadyRecorded, true);
  assert.equal(
    (await (await fetch(url.origin + '/api/tasks?state=handoff', { headers })).json()).tasks[0]
      .checkpoint.next,
    progressRequest.note.next,
  );
  const savedContext = await (
    await fetch(url.origin + '/tasks/reading-list/api/saved-context', { headers })
  ).json();
  assert.equal(savedContext.kind, 'saved-task-context');
  assert.equal(savedContext.checkpoint.note.next, progressRequest.note.next);
  assert.equal(savedContext.sourceReview, 'not-performed');
  assert.equal(Object.hasOwn(savedContext, 'taskDigest'), false);
  assert.equal(Object.hasOwn(savedContext, 'delivery'), false);
  const navigationPlan = await (
    await fetch(url.origin + '/tasks/reading-list/api/plan', { headers })
  ).json();
  const planDraftShell = await (await fetch(url.origin + '/tasks/reading-list/plan')).text();
  assert.match(planDraftShell, /id="draft-remember"/);
  assert.match(planDraftShell, /id="draft-comparison"/);
  assert.match(planDraftShell, /function parsePlanDraft/);
  const resultsShell = await (await fetch(url.origin + '/tasks/reading-list/results')).text();
  assert.match(resultsShell, /id="scenario-detail"/);
  assert.match(resultsShell, /id="work-output"/);
  assert.match(resultsShell, /id="output-file-search"/);
  assert.match(resultsShell, /id="output-file-status"/);
  assert.match(resultsShell, /id="output-context-check"/);
  assert.match(resultsShell, /Compare current inputs|核对当前输入/);
  assert.match(resultsShell, /function parseRecordedPatch/);
  assert.ok(!resultsShell.includes(headers.Authorization.slice('Bearer '.length)));
  const packageCandidateOriginal = Buffer.from('Package navigation original');
  const packageCandidate = {
    version: 1,
    id: randomUUID(),
    title: 'Saved package result',
    producer: { kind: 'external', identity: 'package-test', description: 'Local package fixture' },
    components: [
      {
        id: 'web',
        title: 'Reading list',
        build: {
          identity: 'package-fixture',
          inputs: [
            {
              source: 'app',
              scope: 'Declared fixture source',
              files: [
                {
                  path: 'server.mjs',
                  sha256: createHash('sha256')
                    .update(await readFile(join(fullstack, 'server.mjs')))
                    .digest('hex'),
                },
              ],
            },
          ],
          configuration: [],
          records: ['original'],
        },
        artifacts: ['web'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'web', kind: 'local', original: 'original' }],
    entries: [],
    originals: [
      { id: 'original', path: 'package-candidate-original.txt', description: 'Fixture original' },
    ],
    limitations: ['No runtime or acceptance assertion'],
  };
  await writeFile(join(fullstack, 'package-candidate-original.txt'), packageCandidateOriginal);
  await writeFile(join(fullstack, 'package-candidate.json'), JSON.stringify(packageCandidate));
  const packageCandidateSaved = JSON.parse(
    run(
      binary,
      [
        'candidate',
        'add',
        'reading-list',
        '--root',
        fullstack,
        '--file',
        join(fullstack, 'package-candidate.json'),
      ],
      temp,
    ),
  );
  const unselectedResults = await (
    await fetch(url.origin + '/tasks/reading-list/api/results', { headers })
  ).json();
  assert.equal(unselectedResults.executed, false);
  assert.equal(unselectedResults.selection.receipt, null);
  assert.equal(unselectedResults.delivery.receipt.verdict, null);
  assert.equal(unselectedResults.capabilities.allowFeedback, true);
  assert.equal(unselectedResults.candidates.records.length, 0);
  assert.deepEqual(
    unselectedResults.candidates.history.map((record) => record.title),
    [packageCandidate.title],
  );
  assert.equal(unselectedResults.candidates.history[0].originalIntegrity, 'not-checked');
  assert.match(resultsShell, /id="candidate-history-list"/);
  assert.match(resultsShell, /id="candidate-history-note"/);
  const packageCandidateQuery = new URLSearchParams({
    candidate: packageCandidate.id,
    candidateDigest: packageCandidateSaved.digest,
  });
  const exactCandidateResponse = await fetch(
    url.origin + '/tasks/reading-list/api/results?' + packageCandidateQuery,
    { headers },
  );
  assert.equal(exactCandidateResponse.status, 200);
  const exactCandidateResult = await exactCandidateResponse.json();
  assert.equal(exactCandidateResult.candidates.records[0].reference.id, packageCandidate.id);
  const packageCandidateArchive = join(
    fullstack,
    '.clinx/experience-candidates/reading-list',
    packageCandidate.id,
    'originals/0.bin',
  );
  try {
    await writeFile(packageCandidateArchive, 'Changed original');
    const listedAfterChange = await (
      await fetch(url.origin + '/tasks/reading-list/api/results', { headers })
    ).json();
    assert.equal(listedAfterChange.candidates.history[0].reference.id, packageCandidate.id);
    assert.equal(listedAfterChange.candidates.history[0].originalIntegrity, 'not-checked');
    const selectedAfterChange = await (
      await fetch(url.origin + '/tasks/reading-list/api/results?' + packageCandidateQuery, {
        headers,
      })
    ).json();
    assert.equal(selectedAfterChange.candidates.records.length, 0);
    assert.equal(selectedAfterChange.candidates.selection.candidate.id, packageCandidate.id);
    assert.ok(selectedAfterChange.candidates.issues.length > 0);
  } finally {
    await writeFile(packageCandidateArchive, packageCandidateOriginal);
  }
  const referencedCheck = navigationPlan.task.obligations.find((item) => item.checks?.length)
    .checks[0];
  const taskReferences = await fetch(
    url.origin + '/api/check-references?' + new URLSearchParams({ check: referencedCheck }),
    { headers },
  );
  assert.equal(taskReferences.status, 200);
  const taskReferencePage = await taskReferences.json();
  assert.ok(taskReferencePage.references.some((item) => item.id === 'reading-list'));
  assert.equal(taskReferencePage.snapshot, false);
  assert.equal(taskReferencePage.executed, false);
  const selected = await fetch(url.origin + '/tasks/reading-list/api/delivery', { headers });
  assert.equal((await selected.json()).delivery.task.id, 'reading-list');
  const runs = await fetch(url.origin + '/tasks/reading-list/api/receipts', { headers });
  assert.equal(runs.status, 200);
  assert.ok((await runs.json()).records.some((record) => record.path === product.receipt));
  const evidenceChoice = await fetch(
    url.origin + '/tasks/reading-list/api/delivery?receipt=' + encodeURIComponent(product.receipt),
    { headers },
  );
  assert.equal((await evidenceChoice.json()).delivery.receipt.verdict.decision, 'supported');
  const cleared = await fetch(url.origin + '/tasks/reading-list/api/delivery?receipt=', {
    headers,
  });
  assert.equal((await cleared.json()).delivery.receipt.state, 'not-selected');

  const update = await fetch(url.origin + '/tasks/reading-list/api/feedback/package-feedback', {
    method: 'PATCH',
    headers,
    body: JSON.stringify({
      expectedSequence: 3,
      state: 'investigating',
      actor: 'Package test',
      summary: 'Retain task identity through the workspace entry',
      next: 'Inspect the same report',
      references: [],
    }),
  });
  assert.equal(update.status, 200);
  assert.equal((await update.json()).sequence, 4);
  assert.equal(startup.allowTaskWrites, true);
  const agreement = await (await fetch(url.origin + '/api/agreement', { headers })).json();
  await mkdir(join(fullstack, 'material-fixture'), { recursive: true });
  await writeFile(
    join(fullstack, 'material-fixture/requirement.md'),
    '# Original fixture requirement\n![Design](design.png)\n' +
      '<img src="https://images.example.invalid/design.png?signature=private-fixture">',
  );
  await writeFile(join(fullstack, 'material-fixture/design.png'), 'First fixture image bytes');
  const requirement = {
    expectedConfigDigest: agreement.workspace.configDigest,
    expectedContractDigest: null,
    edit: {
      id: 'recorded-requirement',
      title: 'Recorded from the installed interface',
      outcome: 'Keep a real requirement ready for investigation',
      mode: 'design',
      sources: [agreement.workspace.sources[0].id],
      scope: ['Existing source'],
      invariants: [],
      authority: [],
      nonGoals: [],
      context: [
        { path: 'material-fixture/requirement.md', why: 'Original fixture', role: 'requirement' },
        {
          path: 'material-fixture/historical-plan.md',
          why: 'Excluded historical fixture',
          role: 'derived',
          use: 'exclude',
        },
      ],
    },
  };
  const create = () =>
    fetch(url.origin + '/api/tasks', {
      method: 'POST',
      headers,
      body: JSON.stringify(requirement),
    });
  assert.equal((await create()).status, 200);
  assert.equal((await (await create()).json()).alreadyRecorded, true);
  const taskEndpoint = url.origin + '/tasks/recorded-requirement/api/agreement';
  const recorded = await (await fetch(taskEndpoint, { headers })).json();
  assert.equal(recorded.task.claims, undefined);
  const taskContinuation = JSON.parse(
    run(
      binary,
      ['task', 'handoff', 'recorded-requirement', '--root', fullstack, '--locale', 'zh-CN'],
      temp,
    ),
  );
  assert.equal(taskContinuation.taskId, 'recorded-requirement');
  assert.equal(taskContinuation.snapshot.task.mode, 'design');
  assert.match(taskContinuation.markdown, /# 继续已有工程任务/);
  assert.equal(taskContinuation.snapshot.materials.semanticReview, 'not-performed');
  assert.equal(taskContinuation.snapshot.materials.documents[0].assets[0].state, 'local-bytes');
  assert.equal(taskContinuation.snapshot.materials.documents[0].assets[1].state, 'remote-unread');
  assert.equal(
    taskContinuation.snapshot.task.context.some((ref) => ref.use === 'exclude'),
    false,
  );
  const materialEndpoint = url.origin + '/tasks/recorded-requirement/api/materials';
  const materialResponse = await fetch(materialEndpoint, { headers });
  assert.equal(materialResponse.status, 200);
  const initialMaterials = await materialResponse.json();
  assert.equal(initialMaterials.inspection.governed, true);
  assert.equal(initialMaterials.contractDigest, recorded.contractDigest);
  assert.equal(initialMaterials.inspection.excluded.length, 1);
  assert.equal(initialMaterials.inspection.documents.length, 1);
  assert.doesNotMatch(JSON.stringify(initialMaterials), /signature=|private-fixture|<img/);
  assert.equal((await fetch(materialEndpoint)).status, 401);
  assert.equal((await fetch(materialEndpoint + '?source=other', { headers })).status, 400);
  const continuationEndpoint = url.origin + '/tasks/recorded-requirement/api/continuation';
  const continuation = await (await fetch(continuationEndpoint, { headers })).json();
  assert.equal(continuation.snapshot.task.claims, undefined);
  const hostPreview = await fetch(
    url.origin +
      '/tasks/recorded-requirement/api/host-continuation?host=codex&session=12345678-1234-4234-8234-123456789abc&digest=' +
      continuation.digest,
    { headers },
  );
  assert.equal(hostPreview.status, 200);
  const nativeContinuation = await hostPreview.json();
  assert.equal(nativeContinuation.input.host, 'codex');
  assert.equal(nativeContinuation.input.expectedDigest, continuation.digest);
  assert.deepEqual(nativeContinuation.native.args.slice(0, 2), [
    'resume',
    '12345678-1234-4234-8234-123456789abc',
  ]);
  assert.equal(nativeContinuation.argv.at(-1), '--run');
  const hostOptions = await (
    await fetch(url.origin + '/tasks/recorded-requirement/api/host-sessions', { headers })
  ).json();
  assert.equal(hostOptions.allowHostRead, false);
  assert.ok(hostOptions.scopes.some((x) => x.directory === nativeContinuation.cwd));

  // Parent text and contract stay unchanged; a linked image alone invalidates
  // a governed continuation, including from a separate installed process.
  await writeFile(join(fullstack, 'material-fixture/design.png'), 'Changed fixture image bytes');
  const changedMaterials = await (await fetch(materialEndpoint, { headers })).json();
  assert.equal(changedMaterials.contractDigest, initialMaterials.contractDigest);
  assert.equal(
    changedMaterials.inspection.documents[0].sha256,
    initialMaterials.inspection.documents[0].sha256,
  );
  assert.notEqual(changedMaterials.inspection.digest, initialMaterials.inspection.digest);
  assert.equal(
    (await fetch(continuationEndpoint + '?digest=' + continuation.digest, { headers })).status,
    409,
  );
  const imageChangedContinuation = JSON.parse(
    run(binary, ['task', 'handoff', 'recorded-requirement', '--root', fullstack], temp),
  );
  assert.notEqual(imageChangedContinuation.digest, taskContinuation.digest);
  assert.notEqual(
    imageChangedContinuation.snapshot.taskDigest,
    taskContinuation.snapshot.taskDigest,
  );

  const revision = {
    ...requirement,
    expectedContractDigest: recorded.contractDigest,
    reason: 'Refine recorded scope',
    edit: { ...requirement.edit, scope: ['Refined source scope'] },
  };
  const revise = () =>
    fetch(taskEndpoint, { method: 'PATCH', headers, body: JSON.stringify(revision) });
  assert.equal((await revise()).status, 200);
  assert.equal((await revise()).status, 409);
  assert.equal(
    (await fetch(continuationEndpoint + '?digest=' + continuation.digest, { headers })).status,
    409,
  );
  assert.equal(startup.allowChecks, true);
  const planResponse = await fetch(
    url.origin +
      '/tasks/reading-list/api/execution-plan?' +
      new URLSearchParams({
        scenario: 'persist-and-authorize',
        verification: JSON.stringify(selectedVerification),
      }),
    {
      headers,
    },
  );
  const executionPlan = await planResponse.json();
  assert.equal(planResponse.status, 200);
  assert.equal(executionPlan.preview.plan.selectedScenario.declaration.id, 'persist-and-authorize');
  assert.deepEqual(executionPlan.preview.plan.selectedScenario.outsideClaimObligationIds, [
    'browser-journey',
  ]);
  const executionInput = {
    id: randomUUID(),
    claim: executionPlan.preview.plan.claim,
    expectedDigest: executionPlan.preview.digest,
    allowExternal: false,
    scenario: 'persist-and-authorize',
    verification: selectedVerification,
  };
  const executionEndpoint = url.origin + '/tasks/reading-list/api/executions';
  const executeRequest = () =>
    fetch(executionEndpoint, { method: 'POST', headers, body: JSON.stringify(executionInput) });
  assert.equal((await executeRequest()).status, 202);
  let operation;
  for (let attempt = 0; attempt < 300; attempt++) {
    operation = await (
      await fetch(executionEndpoint + '/' + executionInput.id, { headers })
    ).json();
    if (operation.result) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(operation.state, 'finished');
  const executionHistory = await (
    await fetch(url.origin + '/tasks/reading-list/api/executions', { headers })
  ).json();
  assert.equal(
    executionHistory.records.find((r) => r.id === executionInput.id).runId,
    operation.request.runId,
  );
  assert.equal(executionHistory.records.find((r) => r.id === executionInput.id).state, 'finished');
  assert.equal(executionHistory.receiptIntegrity, 'not-checked');
  assert.equal(operation.request.input.scenario, 'persist-and-authorize');
  assert.equal(operation.request.scenario.id, 'persist-and-authorize');
  assert.equal(operation.receiptAvailable, true);
  const scenarioResults = await (
    await fetch(url.origin + '/tasks/reading-list/api/results?execution=' + executionInput.id, {
      headers,
    })
  ).json();
  assert.equal(scenarioResults.selection.execution, executionInput.id);
  assert.deepEqual(operation.request.input.verification, selectedVerification);
  assert.deepEqual(scenarioResults.recheck.selection, selectedVerification);
  assert.equal(scenarioResults.recheck.original.recorded.path, product.receipt);
  assert.equal(scenarioResults.selection.receipt, operation.receipt);
  assert.equal(scenarioResults.selection.scenario, 'persist-and-authorize');
  assert.equal(scenarioResults.receiptDetails.basis.operation, executionInput.id);
  assert.equal(scenarioResults.historicalScenario.current, 'same');
  assert.equal(scenarioResults.delivery.receipt.verdict.decision, 'supported');
  const executedFiles = await (
    await fetch(
      url.origin +
        '/tasks/reading-list/api/receipt-artifacts?' +
        new URLSearchParams({ receipt: operation.receipt }),
      { headers },
    )
  ).json();
  assert.equal(executedFiles.receiptDigest, operation.receiptDigest);
  assert.equal(executedFiles.taskDigest, operation.request.taskDigest);
  assert.equal(executedFiles.checks[0].observation, 'pass');
  assert.equal(executedFiles.checks[0].junitReportArtifact, 0);
  assert.equal(executedFiles.checks[0].artifacts[0].path, 'http-persistence.stdout');
  assert.equal(typeof executedFiles.checks[0].reason, 'string');
  assert.match(
    await (await fetch(url.origin + '/tasks/reading-list/')).text(),
    /id="check-draft-add"/,
  );
  assert.ok(operation.checks.length > 0);
  assert.ok(operation.checks.every((check) => check.observation === 'pass'));
  assert.equal((await (await executeRequest()).json()).request.runId, operation.request.runId);
  const executionReview = await (
    await fetch(
      url.origin +
        '/tasks/reading-list/api/delivery?receipt=' +
        encodeURIComponent(operation.receipt) +
        '&claim=' +
        encodeURIComponent(executionInput.claim),
      { headers },
    )
  ).json();
  assert.equal(executionReview.delivery.receipt.verdict.decision, 'supported');
  // Installed visual plan authoring must preserve execution separation and stale evidence.
  const planEndpoint = url.origin + '/tasks/reading-list/api/plan';
  const planState = await (await fetch(planEndpoint, { headers })).json();
  assert.equal(planState.allowTaskWrites, true);
  const planDraft = {
    expectedConfigDigest: planState.configDigest,
    expectedContractDigest: planState.contractDigest,
    reason: 'Record a separately required consumer observation',
    plan: {
      claims: [...planState.task.claims, 'consumer-observed'],
      defaultClaim: planState.task.defaultClaim,
      obligations: [
        ...planState.task.obligations,
        {
          id: 'consumer-observed',
          description: 'Actual consumer observation',
          claims: ['consumer-observed'],
          external: 'Observe the reviewed consumer and record its build and environment',
        },
      ],
    },
  };
  const planPreviewResponse = await fetch(planEndpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(planDraft),
  });
  assert.equal(planPreviewResponse.status, 200);
  const planPreview = await planPreviewResponse.json();
  assert.equal(planPreview.executed, false);
  const planSave = await fetch(planEndpoint, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ ...planDraft, expectedPreviewDigest: planPreview.digest }),
  });
  assert.equal(planSave.status, 200);
  const savedPlan = await (await fetch(planEndpoint, { headers })).json();
  assert.equal(savedPlan.task.obligations.at(-1).id, 'consumer-observed');
  const stalePlanReview = await (
    await fetch(
      url.origin +
        '/tasks/reading-list/api/delivery?receipt=' +
        encodeURIComponent(operation.receipt),
      { headers },
    )
  ).json();
  assert.equal(stalePlanReview.delivery.receipt.verdict.applicability, 'stale');
  assert.notEqual(stalePlanReview.delivery.receipt.verdict.decision, 'supported');
  const historicalQuery = new URLSearchParams({
    receipt: operation.receipt,
    operation: executionInput.id,
  });
  const historicalEndpoint = url.origin + '/tasks/reading-list/api/receipt-artifacts';
  const historicalResponse = await fetch(historicalEndpoint + '?' + historicalQuery, { headers });
  assert.equal(historicalResponse.status, 200);
  const historical = await historicalResponse.json();
  assert.equal(historical.basis.currentTask, 'changed');
  assert.equal(historical.receiptDigest, operation.receiptDigest);
  assert.equal(historical.applicability, 'not-checked');
  historicalQuery.set('digest', historical.receiptDigest);
  historicalQuery.set('operationDigest', historical.basis.operationDigest);
  const historicalFile = await fetch(historicalEndpoint + '/0/0?' + historicalQuery, { headers });
  assert.equal(historicalFile.status, 200);
  assert.equal(
    createHash('sha256')
      .update(Buffer.from(await historicalFile.arrayBuffer()))
      .digest('hex'),
    historical.checks[0].artifacts[0].sha256,
  );
  const scenariosEndpoint = url.origin + '/tasks/reading-list/api/scenarios';
  const scenarioState = await (await fetch(scenariosEndpoint, { headers })).json();
  const runsBeforeScenarios = await readdir(join(fullstack, '.clinx/runs'));
  const scenarioDraft = {
    expectedConfigDigest: scenarioState.configDigest,
    expectedContractDigest: scenarioState.contractDigest,
    reason: 'Record an explicit consumer path through the installed interface',
    scenarios: [
      ...(scenarioState.task.scenarios ?? []),
      {
        id: 'installed-consumer',
        title: 'Inspect the existing consumer',
        surfaces: ['web', 'service'],
        entry: 'Existing reading-list page',
        preconditions: ['Isolated test data'],
        steps: ['Open the page', 'Inspect the current result'],
        expected: ['The expected result is visible'],
        recovery: 'Close the owned session',
        obligations: ['consumer-observed'],
      },
    ],
  };
  const scenarioPreviewResponse = await fetch(scenariosEndpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(scenarioDraft),
  });
  assert.equal(scenarioPreviewResponse.status, 200);
  const scenarioPreview = await scenarioPreviewResponse.json();
  assert.equal(scenarioPreview.executed, false);
  assert.deepEqual(scenarioPreview.changes.added, ['installed-consumer']);
  const scenarioSave = () =>
    fetch(scenariosEndpoint, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ ...scenarioDraft, expectedPreviewDigest: scenarioPreview.digest }),
    });
  assert.equal((await scenarioSave()).status, 200);
  assert.equal((await scenarioSave()).status, 409);
  const savedScenarios = await (await fetch(scenariosEndpoint, { headers })).json();
  assert.equal(savedScenarios.task.scenarios.at(-1).id, 'installed-consumer');
  assert.deepEqual(await readdir(join(fullstack, '.clinx/runs')), runsBeforeScenarios);
  const observationsEndpoint = url.origin + '/tasks/reading-list/api/observations';
  const observationsIndex = await (await fetch(observationsEndpoint, { headers })).json();
  const observedId = attachments.records[0].record.id;
  assert.ok(observationsIndex.records.some((entry) => entry.id === observedId));
  assert.equal(observationsIndex.integrity, 'not-checked');
  const inspectedObservation = await (
    await fetch(observationsEndpoint + '/' + observedId, { headers })
  ).json();
  const observedRecord = inspectedObservation.records[0];
  assert.equal(observedRecord.integrity, 'intact');
  assert.equal(observedRecord.localBinding, 'changed');
  assert.ok(observedRecord.bindingChanges.some((change) => change.kind === 'task'));
  assert.equal(observedRecord.remoteState, 'not-checked');
  const archivedDownload = await fetch(
    observationsEndpoint + '/' + observedId + '/artifacts/0?digest=' + observedRecord.recordDigest,
    { headers },
  );
  assert.equal(archivedDownload.status, 200);
  assert.match(archivedDownload.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(
    Buffer.from(await archivedDownload.arrayBuffer()),
    await readFile(join(fullstack, product.receipt)),
  );
  assert.deepEqual(await readdir(join(fullstack, '.clinx/runs')), runsBeforeScenarios);
  const attachmentEndpoint = url.origin + '/tasks/reading-list/api/attachment';
  const captureState = await (await fetch(attachmentEndpoint, { headers })).json();
  assert.equal(captureState.allowAttachments, true);
  const captureDraft = {
    recordId: randomUUID(),
    expectedBindingDigest: captureState.bindingDigest,
    observation: {
      ...JSON.parse(await readFile(observation, 'utf8')),
      scenario: 'installed-consumer',
      obligations: ['consumer-observed'],
      experience: {
        title: 'Original consumer preview',
        url: 'https://example.test/consumer-preview?revision=fixture-one',
      },
    },
  };
  const capturePreviewResponse = await fetch(attachmentEndpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(captureDraft),
  });
  assert.equal(capturePreviewResponse.status, 200);
  const capturePreview = await capturePreviewResponse.json();
  assert.equal(capturePreview.executed, false);
  const capture = () =>
    fetch(attachmentEndpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...captureDraft, expectedPreviewDigest: capturePreview.digest }),
    });
  assert.equal((await capture()).status, 200);
  assert.equal((await capture()).status, 409);
  const captured = await (
    await fetch(observationsEndpoint + '/' + captureDraft.recordId, { headers })
  ).json();
  assert.equal(captured.records[0].integrity, 'intact');
  assert.equal(captured.records[0].localBinding, 'matches');
  assert.equal(captured.records[0].record.observation.outcome, 'inconclusive');
  assert.equal(captured.records[0].record.observation.scenario, 'installed-consumer');
  assert.deepEqual(captured.records[0].record.observation.target, captureDraft.observation.target);
  assert.deepEqual(
    captured.records[0].record.observation.experience,
    captureDraft.observation.experience,
  );
  assert.equal(captured.records[0].remoteState, 'not-checked');
  const capturedResults = await (
    await fetch(url.origin + '/tasks/reading-list/api/results', { headers })
  ).json();
  const capturedMaterial = capturedResults.delivery.evidence.records.find(
    (record) => record.id === captureDraft.recordId,
  );
  assert.deepEqual(capturedMaterial.observation.experience, captureDraft.observation.experience);
  assert.equal(capturedMaterial.recordSha256, captured.records[0].recordSha256);
  assert.equal(
    capturedResults.delivery.task.scenarios.find((scene) => scene.id === 'installed-consumer')
      .target,
    undefined,
  );
  const scenarioObservationsEndpoint = url.origin + '/tasks/reading-list/api/scenario-observations';
  assert.equal((await fetch(scenarioObservationsEndpoint)).status, 401);
  const grouped = await (await fetch(scenarioObservationsEndpoint, { headers })).json();
  assert.deepEqual(grouped.groups.find((g) => g.scenario.id === 'installed-consumer').linked, [
    captureDraft.recordId,
  ]);
  const targetComparison = grouped.groups.find((g) => g.scenario.id === 'installed-consumer')
    .targetComparisons[0];
  assert.equal(targetComparison.observationId, captureDraft.recordId);
  assert.equal(targetComparison.fields.length, 4);
  assert.equal(targetComparison.fields[0].observed, captureDraft.observation.target.identity);
  assert.ok(grouped.unassigned.includes(observedId));
  assert.equal(grouped.executed, false);
  assert.equal(grouped.applicability, 'not-checked');
  assert.equal((await fetch(url.origin + '/tasks/reading-list/scenario-observations')).status, 200);

  // The installed package records a human scenario conclusion through real HTTP.
  // This fixture has no declared target and its observation is inconclusive;
  // retaining an explicit gap must not turn it into accepted consumer behavior.
  const scenarioReviewEndpoint = url.origin + '/tasks/reading-list/api/scenario-reviews';
  const scenarioReviewQuery = new URLSearchParams({ scenario: 'installed-consumer' });
  const {
    scenarioReviewInputSchema: installedScenarioReviewInput,
    scenarioReviewRecordSchema: installedScenarioReviewRecord,
  } = await import(pathToFileURL(join(installed, 'dist/schema.js')).href);
  assert.equal((await fetch(scenarioReviewEndpoint + '?' + scenarioReviewQuery)).status, 401);
  const scenarioReviewBefore = await (
    await fetch(scenarioReviewEndpoint + '?' + scenarioReviewQuery, { headers })
  ).json();
  assert.deepEqual(scenarioReviewBefore.records, []);
  assert.equal(scenarioReviewBefore.latest, null);
  const scenarioReviewPreparation = await fetch(
    scenarioReviewEndpoint + '/prepare?' + scenarioReviewQuery,
    { headers },
  );
  assert.equal(scenarioReviewPreparation.status, 200);
  const scenarioReviewBasis = await scenarioReviewPreparation.json();
  assert.equal(scenarioReviewBasis.snapshot.scenario.id, 'installed-consumer');
  assert.equal(scenarioReviewBasis.head, null);
  assert.equal(scenarioReviewBasis.latestSequence, 0);
  assert.ok(scenarioReviewBasis.snapshot.acceptedBlockers.length > 0);
  assert.ok(
    scenarioReviewBasis.snapshot.observations.some(
      (entry) => entry.id === captureDraft.recordId && entry.outcome === 'inconclusive',
    ),
  );
  const scenarioReviewInput = {
    id: randomUUID(),
    scenario: 'installed-consumer',
    expectedBasisDigest: scenarioReviewBasis.digest,
    expectedHead: scenarioReviewBasis.head,
    decision: 'inconclusive',
    actor: 'Installed package reviewer (local declaration)',
    reason:
      'The packaging fixture retains an inconclusive observation and has no declared consumer target.',
    observations: [{ id: captureDraft.recordId, sha256: captured.records[0].recordSha256 }],
    acknowledgedFailures: [],
  };
  installedScenarioReviewInput.parse(scenarioReviewInput);
  const reviewContractBefore = await readFile(
    join(fullstack, 'clinx/tasks/reading-list/contract.json'),
  );
  const reviewObservationBefore = await readFile(join(fullstack, captured.records[0].path));
  const reviewReceiptBefore = await readFile(join(fullstack, product.receipt));
  const postScenarioReview = (input) =>
    fetch(scenarioReviewEndpoint, { method: 'POST', headers, body: JSON.stringify(input) });
  assert.equal(
    (
      await fetch(scenarioReviewEndpoint, {
        method: 'POST',
        headers: {
          Authorization: headers.Authorization,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(scenarioReviewInput),
      })
    ).status,
    403,
  );
  const rejectedAcceptance = await postScenarioReview({
    ...scenarioReviewInput,
    decision: 'accepted',
  });
  assert.notEqual(rejectedAcceptance.status, 200);
  const scenarioReviewSavedResponse = await postScenarioReview(scenarioReviewInput);
  assert.equal(scenarioReviewSavedResponse.status, 200);
  const scenarioReviewSaved = await scenarioReviewSavedResponse.json();
  installedScenarioReviewRecord.parse(scenarioReviewSaved.record);
  assert.equal(scenarioReviewSaved.taskId, 'reading-list');
  assert.equal(scenarioReviewSaved.id, scenarioReviewInput.id);
  assert.equal(scenarioReviewSaved.record.sequence, 1);
  assert.equal(scenarioReviewSaved.alreadyRecorded, false);
  assert.deepEqual(scenarioReviewSaved.record.input, scenarioReviewInput);
  const exactScenarioReviewUrl =
    scenarioReviewEndpoint + '/' + scenarioReviewInput.id + '?' + scenarioReviewQuery;
  const scenarioReviewExact = await (await fetch(exactScenarioReviewUrl, { headers })).json();
  assert.equal(scenarioReviewExact.scenarioId, 'installed-consumer');
  assert.equal(scenarioReviewExact.sha256, scenarioReviewSaved.sha256);
  assert.deepEqual(scenarioReviewExact.record, scenarioReviewSaved.record);
  const installedReviewBytes = await readFile(
    join(
      fullstack,
      '.clinx/scenario-reviews/reading-list/installed-consumer',
      `000001-${scenarioReviewInput.id}.json`,
    ),
  );
  assert.equal(
    createHash('sha256').update(installedReviewBytes).digest('hex'),
    scenarioReviewSaved.sha256,
  );
  const nextScenarioReviewBasis = await (
    await fetch(scenarioReviewEndpoint + '/prepare?' + scenarioReviewQuery, { headers })
  ).json();
  assert.deepEqual(nextScenarioReviewBasis.head, {
    id: scenarioReviewInput.id,
    digest: scenarioReviewSaved.sha256,
  });
  assert.equal(nextScenarioReviewBasis.digest, scenarioReviewBasis.digest);
  const nextScenarioReviewInput = {
    ...scenarioReviewInput,
    id: randomUUID(),
    expectedHead: nextScenarioReviewBasis.head,
    decision: 'needs-work',
    reason: 'Retain a later explicit request to connect and observe the real consumer.',
  };
  const nextScenarioReviewResponse = await postScenarioReview(nextScenarioReviewInput);
  assert.equal(nextScenarioReviewResponse.status, 200);
  const nextScenarioReview = await nextScenarioReviewResponse.json();
  assert.equal(nextScenarioReview.record.sequence, 2);
  const scenarioReviewHistory = await (
    await fetch(scenarioReviewEndpoint + '?' + scenarioReviewQuery, { headers })
  ).json();
  assert.equal(scenarioReviewHistory.records.length, 2);
  assert.equal(scenarioReviewHistory.latest.record.id, nextScenarioReviewInput.id);
  assert.equal(scenarioReviewHistory.current.applicability, 'current');
  assert.equal(scenarioReviewHistory.latest.record.input.decision, 'needs-work');

  // A later statement and changed inputs cannot prevent exact recovery of the
  // first published UUID; retrying its original payload must not append again.
  const reviewSourcePath = join(fullstack, 'public/app.js');
  const reviewSourceBefore = await readFile(reviewSourcePath);
  try {
    await writeFile(
      reviewSourcePath,
      Buffer.concat([
        reviewSourceBefore,
        Buffer.from('\n// Isolated package review applicability change.\n'),
      ]),
    );
    const staleScenarioReview = await (
      await fetch(scenarioReviewEndpoint + '?' + scenarioReviewQuery, { headers })
    ).json();
    assert.equal(staleScenarioReview.current.applicability, 'stale');
    assert.equal(staleScenarioReview.latest.record.id, nextScenarioReviewInput.id);
    const recoveredScenarioReview = await (await fetch(exactScenarioReviewUrl, { headers })).json();
    assert.deepEqual(recoveredScenarioReview.record.input, scenarioReviewInput);
    assert.equal(recoveredScenarioReview.sha256, scenarioReviewSaved.sha256);
    const replayedScenarioReview = await postScenarioReview(scenarioReviewInput);
    assert.equal(replayedScenarioReview.status, 200);
    const recoveredAcknowledgement = await replayedScenarioReview.json();
    assert.equal(recoveredAcknowledgement.alreadyRecorded, true);
    assert.equal(recoveredAcknowledgement.record.sequence, 1);
    assert.equal(recoveredAcknowledgement.sha256, scenarioReviewSaved.sha256);
    assert.notEqual(
      (await postScenarioReview({ ...scenarioReviewInput, reason: 'Different content, same ID' }))
        .status,
      200,
    );
  } finally {
    await writeFile(reviewSourcePath, reviewSourceBefore);
  }
  const recoveredScenarioHistory = await (
    await fetch(scenarioReviewEndpoint + '?' + scenarioReviewQuery, { headers })
  ).json();
  assert.equal(recoveredScenarioHistory.records.length, 2);
  assert.equal(recoveredScenarioHistory.current.applicability, 'current');
  assert.deepEqual(
    await readFile(join(fullstack, 'clinx/tasks/reading-list/contract.json')),
    reviewContractBefore,
  );
  assert.deepEqual(
    await readFile(join(fullstack, captured.records[0].path)),
    reviewObservationBefore,
  );
  assert.deepEqual(await readFile(join(fullstack, product.receipt)), reviewReceiptBefore);
  assert.deepEqual(await readdir(join(fullstack, '.clinx/runs')), runsBeforeScenarios);
  assert.match(
    await (await fetch(url.origin + '/tasks/reading-list/results')).text(),
    /id="scenario-review-form"/,
  );
  const diagnosticsPage = await fetch(url.origin + '/tasks/reading-list/diagnostic-comparison');
  assert.equal(diagnosticsPage.status, 200);
  assert.match(await diagnosticsPage.text(), /data-comparison="diagnostics"/);
  // Original archived host fixture: the installed code-review flow is read/write
  // feedback only. It must not start a native turn or a project check.
  const { canonical: installedCanonical, sha256: installedSha } = await import(
    pathToFileURL(join(installed, 'dist/files.js')).href
  );
  const { hostCheckout: installedCheckout } = await import(
    pathToFileURL(join(installed, 'dist/host-checkout.js')).href
  );
  const { readTask: installedReadTask } = await import(
    pathToFileURL(join(installed, 'dist/task.js')).href
  );
  const { openWorkspace: installedWorkspace } = await import(
    pathToFileURL(join(installed, 'dist/workspace.js')).href
  );
  const canonicalProject = await realpath(fullstack);
  const fixtureGit = (args) => {
    const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: canonicalProject,
      encoding: 'utf8',
      timeout: 10000,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
        ),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  fixtureGit(['init', '--template=', '-b', 'codex/package-diff']);
  fixtureGit(['add', 'public/app.js']);
  fixtureGit([
    '-c',
    'user.name=Package fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgSign=false',
    'commit',
    '-m',
    'Original package diff baseline',
  ]);
  const reviewOperation = randomUUID(),
    reviewSession = randomUUID();
  const reviewDirectory = join(
    fullstack,
    '.clinx/browser-host-operations/reading-list',
    reviewOperation,
  );
  const reviewContinuation = 'Original package code-review fixture';
  const reviewRequest = {
    version: 1,
    taskId: 'reading-list',
    input: {
      id: reviewOperation,
      session: reviewSession,
      locale: 'en',
      expectedDigest: 'a'.repeat(64),
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: canonicalProject,
    checkout: await installedCheckout(canonicalProject),
    taskDigest: (
      await installedReadTask(await installedWorkspace(canonicalProject), 'reading-list')
    ).taskDigest,
    inheritedUserRequests: { version: 1, sources: [] },
    continuationDigest: installedSha(reviewContinuation),
    socket: { path: join(temp, 'unused-review.sock'), dev: 1, ino: 1, uid: 501 },
  };
  const reviewRequestDigest = installedSha(installedCanonical(reviewRequest));
  const reviewOutput = {
    version: 1,
    id: reviewOperation,
    taskId: 'reading-list',
    requestDigest: reviewRequestDigest,
    threadId: reviewSession,
    turnId: 'fixture-turn',
    recordedAt: '2026-01-01T00:01:00Z',
    messages: [],
    fileChanges: [
      {
        id: 'patch-1',
        status: 'completed',
        changes: [
          {
            path: 'public/app.js',
            kind: 'update',
            movePath: null,
            diff: '@@ -1 +1 @@\n-old\n+new\n',
            truncated: false,
          },
        ],
      },
    ],
    diff: null,
    incomplete: false,
  };
  const reviewBytes = JSON.stringify(reviewOutput) + '\n',
    reviewSelection = {
      operation: reviewOperation,
      outputDigest: installedSha(reviewBytes),
      itemId: 'patch-1',
      changeIndex: 0,
    };
  await mkdir(reviewDirectory, { recursive: true });
  await writeFile(join(reviewDirectory, 'request.json'), JSON.stringify(reviewRequest));
  await writeFile(join(reviewDirectory, 'continuation.md'), reviewContinuation);
  await writeFile(join(reviewDirectory, 'output.json'), reviewBytes);
  await writeFile(
    join(reviewDirectory, 'result.json'),
    JSON.stringify({
      version: 1,
      id: reviewOperation,
      taskId: 'reading-list',
      requestDigest: reviewRequestDigest,
      finishedAt: '2026-01-01T00:01:00Z',
      state: 'completed',
      turn: 'fixture-turn',
      error: null,
      outputDigest: reviewSelection.outputDigest,
    }),
  );
  const codeReviewEndpoint = url.origin + '/tasks/reading-list/api/code-review';
  // Original local archive fixtures exercise installed readers only. No native
  // command, permission change or approval response is sent by this test.
  const approvalEndpoint = url.origin + '/tasks/reading-list/api/host-turns/' + reviewOperation;
  const readApproval = async () => {
    const response = await fetch(approvalEndpoint, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const initialArchive = await readApproval();
  assert.equal(initialArchive.approvalHistory.status, 'missing');
  assert.deepEqual(initialArchive.request.inheritedUserRequests, { version: 1, sources: [] });
  const {
    archiveHostApproval: installedArchiveApproval,
    recordHostApprovalSend: installedRecordApprovalSend,
  } = await import(pathToFileURL(join(installed, 'dist/host-turn-approvals.js')).href);
  const approvalKey = '"package-request"',
    approvalRelative = `.clinx/browser-host-operations/reading-list/${reviewOperation}`;
  const approval = await installedArchiveApproval(
    canonicalProject,
    approvalRelative,
    reviewRequest,
    'fixture-turn',
    approvalKey,
    'item/commandExecution/requestApproval',
    {
      threadId: reviewSession,
      turnId: 'fixture-turn',
      itemId: 'package-item',
      command: 'echo "not-retained-package-value"',
      reason: 'not-retained-package-value',
      cwd: canonicalProject,
    },
  );
  const approvalFile = join(reviewDirectory, `approval-${installedSha(approvalKey)}.json`),
    approvalBytes = await readFile(approvalFile);
  assert.ok(!approvalBytes.toString().includes('not-retained-package-value'));
  const replyBytes =
    JSON.stringify({
      requestDigest: reviewRequestDigest,
      request: approvalKey,
      turn: 'fixture-turn',
      method: approval.record.method,
      decision: 'decline',
      createdAt: '2026-01-01T00:02:00Z',
      approvalDigest: approval.digest,
    }) + '\n';
  await writeFile(join(reviewDirectory, `reply-${installedSha(approvalKey)}.json`), replyBytes);
  assert.equal((await readApproval()).approvalHistory.entries[0].reply.state, 'reserved');
  await installedRecordApprovalSend(canonicalProject, approvalRelative, {
    version: 1,
    requestDigest: reviewRequestDigest,
    request: approvalKey,
    turn: 'fixture-turn',
    approvalDigest: approval.digest,
    replyDigest: installedSha(replyBytes),
    attemptedAt: '2026-01-01T00:02:01Z',
  });
  const approvalRead = await readApproval();
  assert.equal(approvalRead.approvalHistory.entries[0].reply.state, 'send-attempted');
  assert.equal(approvalRead.approvalHistory.entries[0].hostApplied, 'unknown');
  await writeFile(approvalFile, '{"changed":true}');
  const changedApproval = await readApproval();
  assert.equal(changedApproval.state, 'completed');
  assert.equal(changedApproval.approvalHistory.status, 'unavailable');
  await writeFile(approvalFile, approvalBytes);
  const approvalPage = await fetch(url.origin + '/tasks/reading-list/agent');
  assert.equal(approvalPage.status, 200);
  assert.match(await approvalPage.text(), /id="approval-history"/);
  const codePreview = await (
    await fetch(
      codeReviewEndpoint +
        '?' +
        new URLSearchParams({ selection: JSON.stringify(reviewSelection) }),
      { headers },
    )
  ).json();
  assert.equal(codePreview.origin.path, 'public/app.js');
  const comment = {
    id: randomUUID(),
    selection: reviewSelection,
    observedTaskDigest: codePreview.taskDigest,
    reportedAt: new Date().toISOString(),
    reporter: 'Package reviewer (unverified)',
    actual: 'The recorded change needs an empty-list case.',
    expected: 'Describe and test empty-list behavior.',
  };
  const saveCode = () =>
    fetch(codeReviewEndpoint, { method: 'POST', headers, body: JSON.stringify(comment) });
  assert.equal((await saveCode()).status, 200);
  assert.equal((await (await saveCode()).json()).alreadyRecorded, true);
  const codeHandoff = await (
    await fetch(
      url.origin +
        '/tasks/reading-list/api/continuation?' +
        new URLSearchParams({ feedback: comment.id, focus: 'build' }),
      { headers },
    )
  ).json();
  assert.equal(
    codeHandoff.snapshot.selectedFeedback.report.codeReview.selection.outputDigest,
    reviewSelection.outputDigest,
  );
  const resultProblem = {
    id: randomUUID(),
    reportedAt: new Date().toISOString(),
    locale: 'zh-CN',
    actual: 'The empty list still needs investigation.',
    origin: { kind: 'code-review', selection: reviewSelection, taskDigest: codePreview.taskDigest },
  };
  const resultProblemEndpoint = url.origin + '/tasks/reading-list/api/result-feedback';
  const resultProblemResponse = await fetch(resultProblemEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(resultProblem),
  });
  assert.equal(resultProblemResponse.status, 200);
  const resultProblemHistory = await resultProblemResponse.json();
  const { resultFeedbackMatches: installedResultFeedbackMatches } = await import(
    pathToFileURL(join(installed, 'dist/result-feedback.js')).href
  );
  assert.equal(installedResultFeedbackMatches(resultProblemHistory.report, resultProblem), true);
  assert.equal(resultProblemHistory.recordedState, 'open');
  assert.match(resultProblemHistory.report.expected, /未提供具体预期/);
  const restoredProblem = await (
    await fetch(url.origin + '/tasks/reading-list/api/feedback/' + resultProblem.id, { headers })
  ).json();
  assert.deepEqual(restoredProblem.report, resultProblemHistory.report);
  const repairAvailability = await fetch(
    url.origin + '/tasks/reading-list/api/feedback-repairs/availability',
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ input: resultProblem }),
    },
  );
  assert.equal(repairAvailability.status, 200);
  assert.equal(typeof (await repairAvailability.json()).available, 'boolean');
  const refusedProblem = {
    ...resultProblem,
    id: randomUUID(),
    origin: { ...resultProblem.origin, taskDigest: '0'.repeat(64) },
  };
  const refusedProblemResponse = await fetch(resultProblemEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(refusedProblem),
  });
  assert.equal(refusedProblemResponse.status, 400);
  const refusedProblemBody = await refusedProblemResponse.json();
  assert.equal(refusedProblemBody.notRecorded, true);
  assert.equal(refusedProblemBody.taskId, 'reading-list');
  assert.deepEqual(refusedProblemBody.input, refusedProblem);
  assert.match(
    await (await fetch(url.origin + '/tasks/reading-list/results')).text(),
    /id="code-review-save"/,
  );
  // Inspect real working bytes through the installed server, including terminal
  // edits that have no native patch event. The read never rewrites its inputs.
  const appPath = join(fullstack, 'public/app.js'),
    originalApp = await readFile(appPath),
    indexBefore = await readFile(join(fullstack, '.git/index')),
    archiveBefore = await readFile(join(reviewDirectory, 'request.json'));
  await writeFile(
    appPath,
    Buffer.concat([originalApp, Buffer.from('\n// Package working change\n')]),
  );
  const changesEndpoint = url.origin + '/tasks/reading-list/api/working-changes';
  assert.equal((await fetch(changesEndpoint + '?operation=' + reviewOperation)).status, 401);
  const changesResponse = await fetch(changesEndpoint + '?operation=' + reviewOperation, {
    headers,
  });
  assert.equal(
    changesResponse.status,
    200,
    changesResponse.status === 200 ? undefined : await changesResponse.text(),
  );
  const changes = await changesResponse.json();
  assert.ok(
    changes.snapshot.entries.some(
      (file) => file.path === 'public/app.js' && file.kind === 'modified',
    ),
  );
  const changeQuery = new URLSearchParams({
    operation: reviewOperation,
    snapshot: changes.snapshot.digest,
    path: 'public/app.js',
  });
  const patchResponse = await fetch(changesEndpoint + '?' + changeQuery, { headers });
  assert.equal(patchResponse.status, 200);
  assert.match((await patchResponse.json()).file.patch, /\+\/\/ Package working change/);
  assert.deepEqual(await readFile(join(fullstack, '.git/index')), indexBefore);
  assert.deepEqual(await readFile(join(reviewDirectory, 'request.json')), archiveBefore);
  await writeFile(appPath, originalApp);
  assert.notEqual((await fetch(changesEndpoint + '?' + changeQuery, { headers })).status, 200);
  assert.deepEqual(await readdir(join(fullstack, '.clinx/runs')), runsBeforeScenarios);
  const linkedRun = JSON.parse(
    run(
      binary,
      ['verify', 'reading-list', '--run', '--root', fullstack, '--work', reviewOperation],
      temp,
    ),
  );
  assert.equal(linkedRun.work.id, reviewOperation);
  const linkedReview = await (
    await fetch(url.origin + '/tasks/reading-list/api/results?work=' + reviewOperation, { headers })
  ).json();
  assert.equal(linkedReview.selection.execution, linkedRun.execution);
  assert.equal(linkedReview.selection.receipt, linkedRun.receipt);
  assert.equal(linkedReview.selection.claimSource, 'work');
  assert.equal(linkedReview.workChecks.automatic, true);
  assert.equal(linkedReview.delivery.receipt.verdict.decision, 'supported');
  assert.deepEqual(await readFile(join(reviewDirectory, 'request.json')), archiveBefore);
  assert.deepEqual(await readFile(appPath), originalApp);
  browserProcess.kill('SIGTERM');
  assert.deepEqual(await browserClosed, [0, null]);
  await assert.rejects(fetch(url.origin));
} finally {
  if (browserProcess.exitCode === null && browserProcess.signalCode === null)
    browserProcess.kill('SIGKILL');
}
// First-time project setup must work from the installed command, without a checkout.
const setupRoot = await mkdtemp(join(temp, 'setup-'));
await writeFile(join(setupRoot, 'existing.txt'), 'existing user file');
const setupProcess = spawn(
  binary,
  ['workbench', '--root', setupRoot, '--allow-host-setup', '--json'],
  {
    cwd: temp,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
const setupClosed = once(setupProcess, 'exit');
try {
  const startup = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('Setup server startup timed out')), 15000);
    setupProcess.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    setupProcess.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('Setup server exited'));
    });
    setupProcess.stdout.on('data', (chunk) => {
      output += chunk;
      if (output.includes('\n')) {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(output.split('\n')[0]));
        } catch (error) {
          reject(error);
        }
      }
    });
  });
  assert.equal(startup.mode, 'workbench');
  assert.equal(startup.allowWorkspaceSetup, true);
  assert.equal(startup.allowHostSetup, true);
  assert.equal(startup.allowChecks, false);
  assert.equal(startup.allowHostTurns, false);
  assert.equal(startup.allowHostCreate, false);
  const url = new URL(startup.url),
    headers = {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
      Origin: url.origin,
      'Content-Type': 'application/json',
    };
  const connectionPage = await fetch(url.origin + '/connections');
  assert.equal(connectionPage.status, 200);
  assert.match(await connectionPage.text(), /id="connection-form"/);
  const connectionBefore = await (
    await fetch(url.origin + '/api/host-connection', { headers })
  ).json();
  assert.equal(connectionBefore.allowSetup, true);
  assert.equal(connectionBefore.enabled, false);
  const connectionInput = {
    id: randomUUID(),
    socket: join(setupRoot, 'existing.txt'),
    allowCreate: false,
  };
  const connectionFailed = await (
    await fetch(url.origin + '/api/host-connection', {
      method: 'POST',
      headers,
      body: JSON.stringify(connectionInput),
    })
  ).json();
  assert.equal(connectionFailed.enabled, false);
  assert.equal(connectionFailed.attempt.state, 'failed');
  assert.equal(connectionFailed.attempt.input.id, connectionInput.id);
  assert.deepEqual(await readdir(setupRoot), ['existing.txt']);
  const entry = await (await fetch(url.origin + '/api/workspace/entry', { headers })).json();
  assert.equal(entry.workspace.state, 'absent');
  assert.equal(entry.workspace.executed, false);
  const state = await (await fetch(url.origin + '/api/workspace', { headers })).json();
  assert.equal(state.workspace.state, 'absent');
  const inputListing = await (
    await fetch(url.origin + '/api/workspace/inputs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: '.' }),
    })
  ).json();
  assert.equal(inputListing.executed, false);
  assert.equal(inputListing.recursive, false);
  assert.ok(
    inputListing.entries.some((entry) => entry.name === 'existing.txt' && entry.kind === 'file'),
  );
  assert.equal((await readdir(setupRoot)).includes('clinx.config.json'), false);

  const setup = {
    name: 'installed-setup',
    sources: [{ id: 'main', path: '.', inputs: ['existing.txt'] }],
  };
  const preview = await (
    await fetch(url.origin + '/api/workspace/preview', {
      method: 'POST',
      headers,
      body: JSON.stringify(setup),
    })
  ).json();
  assert.equal(preview.sources[0].files, 1);
  const save = () =>
    fetch(url.origin + '/api/workspace', {
      method: 'POST',
      headers,
      body: JSON.stringify({ setup, expectedDigest: preview.digest }),
    });
  assert.equal((await save()).status, 200);
  assert.equal((await (await save()).json()).alreadyConfigured, true);
  const config = JSON.parse(await readFile(join(setupRoot, 'clinx.config.json'), 'utf8'));
  assert.deepEqual(config.checks, []);
  assert.equal(await readFile(join(setupRoot, 'existing.txt'), 'utf8'), 'existing user file');
  assert.equal(
    (
      await fetch(url.origin + '/api/tasks', {
        method: 'POST',
        headers: { ...headers, Authorization: '' },
        body: '{}',
      })
    ).status,
    401,
  );
  const intakeContext = await (await fetch(url.origin + '/api/agreement', { headers })).json();
  const intakeRequest = {
    expectedConfigDigest: intakeContext.workspace.configDigest,
    expectedContractDigest: null,
    intake: {
      id: 'first-requirement',
      text: 'Keep existing notes when adding sorting.',
      sources: ['main'],
      locale: 'en',
    },
  };
  const intakeSaved = await fetch(url.origin + '/api/tasks', {
    method: 'POST',
    headers,
    body: JSON.stringify(intakeRequest),
  });
  assert.equal(intakeSaved.status, 200);
  const savedIntake = await (
    await fetch(url.origin + '/tasks/first-requirement/api/agreement', { headers })
  ).json();
  assert.equal(savedIntake.task.intake.text, intakeRequest.intake.text);
  assert.equal(savedIntake.task.mode, 'design');
  assert.deepEqual(savedIntake.task.authority, []);
  assert.equal(
    (
      await fetch(url.origin + '/tasks/first-requirement/api/host-session-creations', {
        method: 'POST',
        headers,
        body: '{}',
      })
    ).status,
    403,
  );
  const checkCatalogEndpoint = url.origin + '/api/check-catalog';
  const checkCatalog = await (await fetch(checkCatalogEndpoint, { headers })).json();
  assert.equal(checkCatalog.allowCheckWrites, true);
  const checkDraft = {
    expectedConfigDigest: checkCatalog.configDigest,
    editId: null,
    reason: 'Inspect installed registration without executing it',
    check: {
      id: 'installed-check',
      source: 'main',
      description: 'Unexecuted definition',
      command: [process.execPath, '-e', 'throw new Error("registration must not execute")'],
      cwd: '.',
      timeoutMs: 1000,
      sideEffects: 'local',
      result: { format: 'exit-code' },
    },
  };
  const checkPreviewResponse = await fetch(checkCatalogEndpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(checkDraft),
  });
  assert.equal(checkPreviewResponse.status, 200);
  const checkPreview = await checkPreviewResponse.json();
  assert.equal(checkPreview.executed, false);
  const checkSaveResponse = await fetch(checkCatalogEndpoint, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ ...checkDraft, expectedPreviewDigest: checkPreview.digest }),
  });
  assert.equal(checkSaveResponse.status, 200);
  const checkSaved = await checkSaveResponse.json();
  assert.equal(
    JSON.parse(await readFile(join(setupRoot, 'clinx.config.json'), 'utf8')).checks[0].id,
    'installed-check',
  );
  assert.equal(
    JSON.parse(await readFile(join(setupRoot, checkSaved.revision), 'utf8')).phase,
    'prepared',
  );
  assert.ok(!(await readdir(join(setupRoot, '.clinx'))).includes('runs'));
  assert.equal(
    (
      await fetch(url.origin + '/tasks/absent/api/executions', {
        method: 'POST',
        headers,
        body: '{}',
      })
    ).status,
    403,
  );
  assert.equal(await readFile(join(setupRoot, 'existing.txt'), 'utf8'), 'existing user file');
  assert.equal(startup.allowSourceRelocation, true);
  await mkdir(join(setupRoot, 'checkout'));
  await writeFile(join(setupRoot, 'checkout/existing.txt'), 'isolated checkout input');
  const sourceEndpoint = url.origin + '/api/source-locations';
  const sourceCatalog = await (await fetch(sourceEndpoint, { headers })).json();
  const sourceDraft = {
    source: 'main',
    path: 'checkout',
    reason: 'Installed source relocation',
    expectedConfigDigest: sourceCatalog.configDigest,
  };
  const sourcePreviewResponse = await fetch(sourceEndpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(sourceDraft),
  });
  assert.equal(sourcePreviewResponse.status, 200);
  const sourcePreview = await sourcePreviewResponse.json();
  assert.equal(sourcePreview.comparison, 'changed');
  const beforeRelocation = await readFile(join(setupRoot, 'clinx.config.json'), 'utf8');
  const relocation = await fetch(sourceEndpoint, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ ...sourceDraft, expectedPreviewDigest: sourcePreview.digest }),
  });
  assert.equal(relocation.status, 200);
  const relocated = await relocation.json();
  assert.equal(
    JSON.parse(await readFile(join(setupRoot, relocated.revision), 'utf8')).previousText,
    beforeRelocation,
  );
  const updated = JSON.parse(await readFile(join(setupRoot, 'clinx.config.json'), 'utf8'));
  assert.equal(updated.sources[0].path, 'checkout');
  assert.deepEqual(updated.checks, JSON.parse(beforeRelocation).checks);
  assert.equal(await readFile(join(setupRoot, 'existing.txt'), 'utf8'), 'existing user file');
  assert.ok(!(await readdir(join(setupRoot, '.clinx'))).includes('runs'));
  assert.equal((await fetch(url.origin + '/sources')).status, 200);
  assert.equal(startup.allowSourceRegistration, true);
  await mkdir(join(setupRoot, 'second-project'));
  await writeFile(join(setupRoot, 'second-project/input.txt'), 'additional real input');
  const registrationCatalog = await (await fetch(sourceEndpoint, { headers })).json();
  const registrationInput = {
    expectedConfigDigest: registrationCatalog.configDigest,
    source: { id: 'second', path: 'second-project', inputs: ['input.txt'] },
    reason: 'Installed source registration',
  };
  const registrationEndpoint = url.origin + '/api/source-registrations';
  const registrationPreviewResponse = await fetch(registrationEndpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(registrationInput),
  });
  assert.equal(registrationPreviewResponse.status, 200);
  const registrationPreview = await registrationPreviewResponse.json();
  assert.equal(registrationPreview.after.files, 1);
  const registrationBefore = await readFile(join(setupRoot, 'clinx.config.json'), 'utf8');
  const registrationResponse = await fetch(registrationEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...registrationInput,
      expectedPreviewDigest: registrationPreview.digest,
    }),
  });
  assert.equal(registrationResponse.status, 200);
  const registrationSaved = await registrationResponse.json();
  assert.equal(
    JSON.parse(await readFile(join(setupRoot, registrationSaved.revision), 'utf8')).previousText,
    registrationBefore,
  );
  const registrationConfig = JSON.parse(
    await readFile(join(setupRoot, 'clinx.config.json'), 'utf8'),
  );
  assert.deepEqual(registrationConfig.checks, updated.checks);
  assert.deepEqual(registrationConfig.sources.slice(0, 1), updated.sources);
  assert.equal(registrationConfig.sources[1].id, 'second');
  assert.ok(!(await readdir(join(setupRoot, '.clinx'))).includes('runs'));
  setupProcess.kill('SIGTERM');
  assert.deepEqual(await setupClosed, [0, null]);
} finally {
  if (setupProcess.exitCode === null && setupProcess.signalCode === null)
    setupProcess.kill('SIGKILL');
}

const savedConfig = await readFile(join(fullstack, 'clinx.config.json'));
await writeFile(join(fullstack, 'clinx.config.json'), '{broken');
const historyWithoutConfig = JSON.parse(
  run(
    binary,
    [
      'evidence',
      'list',
      'reading-list',
      '--root',
      fullstack,
      '--record',
      attachments.records[0].record.id,
    ],
    temp,
  ),
);
assert.equal(historyWithoutConfig.records[0].integrity, 'intact');
assert.equal(historyWithoutConfig.records[0].localBinding, 'unknown');
assert.equal(historyWithoutConfig.records[0].bindingChanges, null);
assert.equal(historyWithoutConfig.records[0].record.id, attachments.records[0].record.id);
await writeFile(join(fullstack, 'clinx.config.json'), savedConfig);
const prepared = JSON.parse(
  run(process.execPath, [join(installed, 'evals/prepare.mjs'), 'greenfield'], temp),
);
assert.equal(prepared.executed, false);
const contextCase = JSON.parse(
  run(process.execPath, [join(installed, 'evals/context/prepare.mjs'), 'relocated-project'], temp),
);
assert.ok(!contextCase.evaluator.startsWith(contextCase.workspace + '/'));
assert.equal(
  JSON.parse(await readFile(join(contextCase.workspace, 'checkouts/current/project.json'), 'utf8'))
    .id,
  'public-notices',
);
assert.ok(!(await readdir(contextCase.workspace)).includes('evaluator.json'));
let knowledgeCase = JSON.parse(
  run(process.execPath, [join(installed, 'evals/knowledge/prepare.mjs')], temp),
);
for (const checkpoint of [
  'retrieval',
  'behavior-change',
  'new-consumer',
  'unavailable-source',
  'operational-change',
  'historical-evidence',
  'delivery',
]) {
  knowledgeCase = JSON.parse(
    run(
      process.execPath,
      [join(installed, 'evals/knowledge/prepare.mjs'), '--after', knowledgeCase.evaluator],
      temp,
    ),
  );
  const record = JSON.parse(await readFile(knowledgeCase.evaluator));
  assert.equal(record.checkpoint, checkpoint);
  assert.equal(record.status, 'prepared-not-evaluated');
  assert.ok(!knowledgeCase.evaluator.startsWith(knowledgeCase.workspace + '/'));
}
assert.deepEqual(await readdir(prepared.workspace), []);
const cold = JSON.parse(
  run(process.execPath, [join(installed, 'evals/prepare.mjs'), 'cold-start', 'baseline'], temp),
);
assert.equal(cold.skill, null);
assert.deepEqual((await readdir(cold.workspace)).sort(), ['PRD.md', 'service', 'viewer']);
const recorded = JSON.parse(
  run(process.execPath, [join(installed, 'evals/prepare.mjs'), 'cold-start', 'skill-cli'], temp),
);
assert.equal(run(process.execPath, [recorded.cli, '--version'], temp).trim(), manifest.version);
const toolRoot = join(recorded.cli, '../..');
const toolDependencies = [];
for (const name of await readdir(join(toolRoot, 'node_modules'))) {
  if (name.startsWith('@')) {
    for (const child of await readdir(join(toolRoot, 'node_modules', name)))
      toolDependencies.push(`${name}/${child}`);
  } else toolDependencies.push(name);
}
assert.deepEqual(toolDependencies.sort(), Object.keys(manifest.dependencies).sort());
const recordedInputs = JSON.parse(await readFile(recorded.inputs, 'utf8'));
assert.ok(
  !Object.keys(recordedInputs.hashes).some((path) =>
    /tools\/clinx\/(evals|examples|src)\//.test(path),
  ),
);
assert.equal(
  JSON.parse(
    run(process.execPath, [recorded.cli, 'inspect', '--root', recorded.workspace, '--json'], temp),
  ).executed,
  false,
);
const bulk = JSON.parse(
  run(process.execPath, [join(installed, 'evals/prepare.mjs'), 'bulk-reset', 'baseline'], temp),
);
assert.equal(bulk.skill, null);
assert.equal(
  await readFile(join(bulk.workspace, 'application.mjs'), 'utf8'),
  await readFile(join(installed, 'evals/fixtures/bulk-reset/application.mjs'), 'utf8'),
);
run(process.execPath, ['--test', 'existing.test.mjs'], bulk.workspace);
const { gradeBulkReset } = await import(join(installed, 'evals/grade-bulk-reset.mjs'));
assert.equal((await gradeBulkReset(bulk.workspace)).passed, false);
const onboarding = await mkdtemp(join(tmpdir(), 'clinx-package-init-'));
run(binary, ['--root', onboarding, 'init', '--agent', 'codex', '--apply'], temp);
assert.ok((await readdir(join(onboarding, '.agents/skills/clinx-delivery'))).includes('SKILL.md'));
assert.equal(
  await readFile(join(onboarding, '.agents/skills/clinx-knowledge/SKILL.md'), 'utf8'),
  await readFile(join(installed, 'skills/clinx-knowledge/SKILL.md'), 'utf8'),
);
assert.equal(
  await readFile(
    join(onboarding, '.agents/skills/clinx-delivery/references/collaboration.md'),
    'utf8',
  ),
  await readFile(join(installed, 'skills/clinx-delivery/references/collaboration.md'), 'utf8'),
);
assert.ok(!(await readdir(onboarding)).includes('clinx.config.json'));
assert.equal(
  await readFile(join(onboarding, '.agents/skills/clinx-delivery/LICENSE'), 'utf8'),
  await readFile(join(installed, 'LICENSE'), 'utf8'),
);
assert.ok(
  (await readdir(join(onboarding, '.agents/skills/clinx-delivery/references'))).includes(
    'delivery.md',
  ),
);
const unconfigured = await mkdtemp(join(tmpdir(), 'clinx-package-inspect-'));
assert.equal(JSON.parse(run(binary, ['inspect', '--root', unconfigured], temp)).configured, false);
assert.deepEqual(await readdir(unconfigured), []);

// Native inventory is static even from a separate installed package.
const nativeFixture = await mkdtemp(join(tmpdir(), 'clinx-package-native-'));
await writeFile(join(nativeFixture, 'build.gradle.kts'), 'error("must not evaluate")');
await writeFile(join(nativeFixture, 'gradlew'), '#!/bin/sh\ntouch wrapper-executed\n');
await mkdir(join(nativeFixture, 'Reading Library.xcodeproj'));
await writeFile(
  join(nativeFixture, 'Reading Library.xcodeproj/project.pbxproj'),
  'original inventory fixture',
);
const nativeBefore = await readdir(nativeFixture);
const nativeInventory = JSON.parse(run(binary, ['inspect', '--root', nativeFixture], temp));
assert.equal(nativeInventory.executed, false);
assert.deepEqual(
  nativeInventory.candidates.map((c) => c.command),
  [
    ['./gradlew', 'tasks', '--all'],
    ['xcodebuild', '-list', '-project', './Reading Library.xcodeproj'],
  ],
);
assert.ok(
  nativeInventory.candidates.every(
    (c) => c.purpose === 'other' && c.readiness === 'not-checked' && c.sideEffects === 'unreviewed',
  ),
);
assert.deepEqual(await readdir(nativeFixture), nativeBefore);
assert.doesNotMatch(
  JSON.stringify(nativeInventory),
  /must not evaluate|original inventory fixture|wrapper-executed/,
);

// A separately installed runner retains real failed-test XML without turning it into success.
const failingProject = await mkdtemp(join(tmpdir(), 'clinx-package-failed-tests-'));
await mkdir(join(failingProject, 'clinx/tasks/diagnose'), { recursive: true });
await writeFile(
  join(failingProject, 'failing.test.cjs'),
  "const test = require('node:test'); const assert = require('node:assert/strict'); test('actual failed assertion', () => assert.equal(1, 2));",
);
await writeFile(
  join(failingProject, 'clinx.config.json'),
  JSON.stringify({
    version: 1,
    name: 'failed-tests',
    sources: [{ id: 'app', path: '.', inputs: ['failing.test.cjs', 'clinx.config.json'] }],
    checks: [
      {
        id: 'native-test',
        source: 'app',
        description: 'Original real failing test',
        command: [
          process.execPath,
          '--test',
          '--test-reporter=junit',
          '--test-reporter-destination=result.xml',
          'failing.test.cjs',
        ],
        result: { format: 'junit', from: 'files', paths: ['result.xml'] },
      },
    ],
  }),
);
await writeFile(
  join(failingProject, 'clinx/tasks/diagnose/contract.json'),
  JSON.stringify({
    version: 1,
    id: 'diagnose',
    title: 'Diagnose failure',
    outcome: 'Retain real failing assertion',
    mode: 'implementation',
    scope: ['Original test'],
    defaultClaim: 'local',
    claims: ['local'],
    obligations: [
      {
        id: 'behavior',
        description: 'Assertion holds',
        claims: ['local'],
        checks: ['native-test'],
      },
    ],
  }),
);
const failedRun = spawnSync(
  binary,
  ['--json', '--root', failingProject, 'verify', 'diagnose', '--run'],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(failedRun.status, 1, failedRun.stderr);
const failedResult = JSON.parse(failedRun.stdout);
const failedReceipt = JSON.parse(
  await readFile(join(failingProject, failedResult.receipt), 'utf8'),
);
assert.equal(failedResult.verdict.decision, 'failed');
assert.equal(failedReceipt.checks[0].exitCode, 1);
assert.deepEqual(failedReceipt.checks[0].summary, { total: 1, passed: 0, failed: 1, skipped: 0 });
assert.match(
  await readFile(join(failingProject, failedResult.receipt, '../native-test.0.xml'), 'utf8'),
  /actual failed assertion/,
);

// Empty name selection can emit a passing Node file wrapper; default minimum must not accept it.
const filteredConfigPath = join(failingProject, 'clinx.config.json');
const filteredConfig = JSON.parse(await readFile(filteredConfigPath, 'utf8'));
filteredConfig.checks[0].command.splice(-1, 0, '--test-name-pattern=__UNMATCHED_CONTROL__');
await writeFile(filteredConfigPath, JSON.stringify(filteredConfig));
const filteredRun = spawnSync(
  binary,
  ['--json', '--root', failingProject, 'verify', 'diagnose', '--run'],
  { cwd: temp, encoding: 'utf8', timeout: 30000 },
);
assert.equal(filteredRun.status, 2, filteredRun.stderr);
const filteredResult = JSON.parse(filteredRun.stdout);
assert.equal(filteredResult.verdict.decision, 'unresolved');
const filteredReceipt = JSON.parse(
  await readFile(join(failingProject, filteredResult.receipt), 'utf8'),
);
assert.equal(filteredReceipt.checks[0].exitCode, 0);
assert.equal(filteredReceipt.checks[0].observation, 'inconclusive');

// Exercise the user's real executable name, with an isolated npm global prefix.
// This does not touch the user's global tools or require the source checkout at runtime.
const prefix = join(temp, 'isolated-prefix');
run(
  'npm',
  [
    'install',
    '--global',
    '--prefix',
    prefix,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--registry=https://registry.npmjs.org',
    tarball,
  ],
  temp,
);
const installedCommand = (args, cwd = temp) => {
  const result = spawnSync('clinx', args, {
    cwd,
    env: { ...process.env, PATH: join(prefix, 'bin') + delimiter + process.env.PATH },
    encoding: 'utf8',
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
  return result.stdout;
};
await assertLockedRuntime(join(prefix, 'lib/node_modules/clinx'));
assert.equal(installedCommand(['--version']).trim(), manifest.version);
assert.match(installedCommand(['task', 'add', '--help']), /Usage: clinx task add/);
assert.match(installedCommand(['inspect'], unconfigured), /Workspace:/);
assert.match(installedCommand(['status'], unconfigured), /acceptance not assessed/);
const localStatus = JSON.parse(installedCommand(['status', '--json'], unconfigured));
assert.equal(localStatus.configuration.state, 'absent');
assert.equal(localStatus.hostDiscovery, 'not-observed');
assert.equal(localStatus.acceptance, 'not-assessed');
assert.deepEqual(await readdir(unconfigured), []);
assert.equal(JSON.parse(installedCommand(['inspect', '--json'], unconfigured)).configured, false);
const practice = join(temp, 'new user practice');
assert.equal(
  JSON.parse(installedCommand(['example', 'copy', 'noticeboard', '--to', practice, '--json']))
    .executed,
  false,
);
installedCommand(['init', '--agent', 'codex', '--apply'], practice);
const installedSkills = JSON.parse(installedCommand(['skill', 'status', '--json'], practice));
assert.equal(installedSkills.matchesPackage, true);
assert.equal(installedSkills.packageRoot, await realpath(join(prefix, 'lib/node_modules/clinx')));
assert.equal(installedSkills.sameVersionDifferentAssets, false);
assert.deepEqual(installedSkills.warnings, []);
installedCommand(['skill', 'update', '--apply'], practice);
installedCommand(['skill', 'remove', '--apply'], practice);
assert.equal(JSON.parse(installedCommand(['skill', 'status', '--json'], practice)).managed, false);
assert.ok((await readdir(practice)).includes('PRD.md'));
assert.ok(!(await readdir(practice)).includes('package.json'));
const productCopy = join(temp, 'copied-product');
installedCommand(['example', 'copy', 'reading-list', '--to', productCopy]);
assert.equal(
  JSON.parse(installedCommand(['verify', 'reading-list', '--run', '--json'], productCopy)).verdict
    .decision,
  'supported',
);
// Work items use the installed server and CLI from an independent workspace.
// This verifies explicit dependency statements and continuity without dispatching an agent.
const workItemWorkspace = join(temp, 'work-item-consumer');
await mkdir(join(workItemWorkspace, 'clinx/tasks/parallel'), { recursive: true });
await mkdir(join(workItemWorkspace, 'src'), { recursive: true });
await writeFile(join(workItemWorkspace, 'src/input.txt'), 'original fixture');
await writeFile(
  join(workItemWorkspace, 'clinx.config.json'),
  JSON.stringify({
    version: 1,
    name: 'work-item-consumer',
    sources: [{ id: 'main', path: '.', inputs: ['src'] }],
    checks: [],
  }),
);
await writeFile(
  join(workItemWorkspace, 'clinx/tasks/parallel/contract.json'),
  JSON.stringify({
    version: 1,
    id: 'parallel',
    title: 'Parallel work',
    outcome: 'Retain work and dependencies',
    mode: 'design',
    scope: ['Original fixture'],
    sources: ['main'],
  }),
);
const { startReview: installedStartReview } = await import(
  pathToFileURL(join(installed, 'dist/review.js')).href
);
const workItemServer = await installedStartReview(workItemWorkspace, 'parallel', {
  allowTaskWrites: true,
});
try {
  const url = new URL(workItemServer.url),
    endpoint = url.origin + '/api/work-items';
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
    Origin: url.origin,
    'Content-Type': 'application/json',
  };
  const before = await (await fetch(endpoint, { headers })).json();
  assert.deepEqual(before.items, []);
  const item = (id, dependsOn = []) => ({
    id,
    title: id,
    outcome: 'Original ' + id + ' output',
    sources: ['main'],
    dependsOn,
  });
  const draft = {
    expectedConfigDigest: before.configDigest,
    expectedContractDigest: before.contractDigest,
    reason: 'Record explicit dependencies',
    workItems: [item('interface'), item('web', ['interface']), item('testing')],
  };
  const preview = await (
    await fetch(endpoint + '/preview', { method: 'POST', headers, body: JSON.stringify(draft) })
  ).json();
  const saved = await fetch(endpoint + '/save', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...draft, expectedPreviewDigest: preview.digest }),
  });
  assert.equal(saved.status, 200, await saved.text());
  const planned = await (await fetch(endpoint, { headers })).json();
  assert.equal(planned.items.find((x) => x.item.id === 'web').readiness.state, 'waiting');
  assert.equal(planned.items.find((x) => x.item.id === 'testing').readiness.state, 'available');
  const progress = await (await fetch(endpoint + '/progress?item=interface', { headers })).json();
  const note = {
    id: randomUUID(),
    expectedHead: progress.head,
    expectedBasisDigest: progress.basisDigest,
    state: 'handoff',
    actor: 'Original fixture reviewer',
    summary: 'The interface note is available for downstream use',
    next: 'Review it while preparing Web work',
    blockers: [],
  };
  const response = await fetch(endpoint + '/progress/save?item=interface', {
    method: 'POST',
    headers,
    body: JSON.stringify(note),
  });
  assert.equal(response.status, 200, await response.text());
  const exact = await (
    await fetch(
      endpoint + '/progress/submission?' + new URLSearchParams({ item: 'interface', id: note.id }),
      { headers },
    )
  ).json();
  assert.deepEqual(exact.record.input, note);
  const ready = await (await fetch(endpoint, { headers })).json();
  const webItem = ready.items.find((x) => x.item.id === 'web');
  assert.equal(webItem.readiness.state, 'available');
  const context = JSON.parse(
    run(
      binary,
      [
        '--root',
        workItemWorkspace,
        'task',
        'handoff',
        'parallel',
        '--work-item',
        JSON.stringify(webItem.selection),
      ],
      temp,
    ),
  );
  assert.deepEqual(context.snapshot.selectedWorkItem.selection, webItem.selection);
  assert.equal(context.snapshot.selectedWorkItem.item.title, 'web');
  const dependency = context.snapshot.selectedWorkItem.dependencyHandoffs.find(
    (entry) => entry.item.id === 'interface',
  );
  assert.equal(dependency.note.summary, note.summary);
  assert.equal(dependency.note.next, note.next);
  const terminalPreview = JSON.parse(
    run(
      binary,
      [
        '--root',
        workItemWorkspace,
        'task',
        'continue',
        'parallel',
        '--host',
        'codex',
        '--source',
        'main',
        '--session',
        randomUUID(),
        '--work-item',
        JSON.stringify(webItem.selection),
      ],
      temp,
    ),
  );
  const itemArgument = terminalPreview.argv.indexOf('--work-item');
  assert.ok(itemArgument >= 0);
  assert.deepEqual(JSON.parse(terminalPreview.argv[itemArgument + 1]), webItem.selection);
  const independentRevision = {
    expectedConfigDigest: ready.configDigest,
    expectedContractDigest: ready.contractDigest,
    reason: 'Clarify only an independent output',
    workItems: ready.task.workItems.map((entry) =>
      entry.id === 'testing' ? { ...entry, outcome: 'Independent recovery scenario notes' } : entry,
    ),
  };
  const independentPreviewResponse = await fetch(endpoint + '/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(independentRevision),
  });
  assert.equal(independentPreviewResponse.status, 200);
  const independentPreview = await independentPreviewResponse.json();
  const revisedResponse = await fetch(endpoint + '/save', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...independentRevision,
      expectedPreviewDigest: independentPreview.digest,
    }),
  });
  assert.equal(revisedResponse.status, 200, await revisedResponse.text());
  const revised = await (await fetch(endpoint, { headers })).json();
  const originalInterface = ready.items.find((entry) => entry.item.id === 'interface');
  const retainedInterface = revised.items.find((entry) => entry.item.id === 'interface');
  assert.equal(retainedInterface.current.applicability, 'current');
  assert.deepEqual(retainedInterface.head, originalInterface.head);
  assert.equal(retainedInterface.basisDigest, originalInterface.basisDigest);
  assert.equal(revised.items.find((entry) => entry.item.id === 'web').readiness.state, 'available');
  assert.equal(retainedInterface.latest.sha256, originalInterface.latest.sha256);
  // Exercise the full proposal adoption path through the installed HTTP and
  // CLI boundaries. This is original fixture data, not a real AI quality eval.
  const proposalContext = JSON.parse(
    run(
      binary,
      ['--root', workItemWorkspace, 'task', 'handoff', 'parallel', '--purpose', 'work-items'],
      temp,
    ),
  );
  assert.equal(proposalContext.purpose, 'work-items');
  assert.equal(proposalContext.focus, 'contract');
  const proposedItems = [...revised.task.workItems, item('consumer-review', ['interface'])];
  const proposal = {
    version: 1,
    kind: 'clinx-work-items',
    taskId: 'parallel',
    basisDigest: proposalContext.digest,
    summary: 'Add a consumer review after the interface output',
    questions: [
      'Confirm how the consumer should recover an uncertain result.',
      'How many minutes may an optional reminder wait?',
      'What short label should the reminder show?',
    ],
    workItems: proposedItems,
  };
  const proposalSource = { text: '```clinx-work-items\n' + JSON.stringify(proposal) + '\n```' };
  const proposalReadResponse = await fetch(endpoint + '/proposals/read', {
    method: 'POST',
    headers,
    body: JSON.stringify(proposalSource),
  });
  assert.equal(
    proposalReadResponse.status,
    200,
    proposalReadResponse.status === 200 ? undefined : await proposalReadResponse.text(),
  );
  const proposalRead = await proposalReadResponse.json();
  assert.equal(proposalRead.current, true);
  assert.equal(proposalRead.origin.kind, 'pasted');
  const proposalInput = {
    source: proposalSource,
    workItems: proposedItems,
    reason: 'Review original consumer decomposition',
  };
  const proposalPreviewResponse = await fetch(endpoint + '/proposals/preview', {
    method: 'POST',
    headers,
    body: JSON.stringify(proposalInput),
  });
  assert.equal(
    proposalPreviewResponse.status,
    200,
    proposalPreviewResponse.status === 200 ? undefined : await proposalPreviewResponse.text(),
  );
  const proposalPreview = await proposalPreviewResponse.json();
  const proposalSave = await fetch(endpoint + '/proposals/save', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...proposalInput,
      expectedProposalDigest: proposalPreview.proposalDigest,
      expectedPreviewDigest: proposalPreview.previewDigest,
    }),
  });
  assert.equal(proposalSave.status, 200, await proposalSave.text());
  const adopted = await (await fetch(endpoint, { headers })).json();
  assert.deepEqual(adopted.task.workItems, proposedItems);
  const adoptionResponse = await fetch(endpoint + '/proposals/adoption', { headers });
  assert.equal(adoptionResponse.status, 200);
  const adoption = await adoptionResponse.json();
  assert.deepEqual(adoption.reference, adopted.task.workItemAdoption);
  assert.equal(adoption.declarationMatch, 'matches');
  assert.equal(adoption.adoption.rawReply, proposalSource.text);
  assert.deepEqual(adoption.adoption.proposal.questions, proposal.questions);
  assert.deepEqual(adoption.adoption.adoptedWorkItems, proposedItems);
  assert.equal(adoption.adoption.previewDigest, proposalPreview.previewDigest);
  const reopened = await installedStartReview(workItemWorkspace, 'parallel', {});
  try {
    const reopenURL = new URL(reopened.url),
      reopenHeaders = { Authorization: 'Bearer ' + reopenURL.hash.slice('#token='.length) },
      persistedResponse = await fetch(new URL('/api/work-items/proposals/adoption', reopenURL), {
        headers: reopenHeaders,
      });
    assert.equal(persistedResponse.status, 200);
    const persisted = await persistedResponse.json();
    assert.deepEqual(persisted.reference, adoption.reference);
    assert.equal(persisted.adoption.rawReply, proposalSource.text);
  } finally {
    await reopened.stop();
  }
  const continuedProposal = JSON.parse(
    run(binary, ['--root', workItemWorkspace, 'task', 'handoff', 'parallel'], temp),
  );
  assert.equal(continuedProposal.purpose, undefined);
  assert.match(continuedProposal.markdown, /Confirm how the consumer should recover/);
  assert.equal(
    adopted.items.find((entry) => entry.item.id === 'interface').current.applicability,
    'current',
  );
  const staleProposal = await fetch(endpoint + '/proposals/read', {
    method: 'POST',
    headers,
    body: JSON.stringify(proposalSource),
  });
  assert.equal((await staleProposal.json()).current, false);
  // Continue original questions through the installed investigation path without
  // making AI recommendations or fixture completion into human acceptance.
  const investigationEndpoint = url.origin + '/api/investigations';
  const investigationInput = { id: randomUUID(), adoption: adoption.reference };
  const investigationPreparedResponse = await fetch(investigationEndpoint + '/inputs', {
    method: 'POST',
    headers,
    body: JSON.stringify(investigationInput),
  });
  assert.equal(
    investigationPreparedResponse.status,
    200,
    investigationPreparedResponse.status === 200 ? '' : await investigationPreparedResponse.text(),
  );
  const investigationPrepared = await investigationPreparedResponse.json();
  assert.equal(investigationPrepared.questionsCount, 3);
  const investigationRecovered = await (
    await fetch(investigationEndpoint + '/inputs/' + investigationInput.id, { headers })
  ).json();
  assert.deepEqual(investigationRecovered.request, investigationInput);
  assert.deepEqual(investigationRecovered.selection, investigationPrepared.selection);
  const investigationContext = JSON.parse(
    run(
      binary,
      [
        '--root',
        workItemWorkspace,
        'task',
        'handoff',
        'parallel',
        '--purpose',
        'investigate',
        '--investigation',
        JSON.stringify(investigationPrepared.selection),
      ],
      temp,
    ),
  );
  assert.equal(investigationContext.purpose, 'investigate');
  assert.equal(investigationContext.focus, 'discover');
  assert.deepEqual(investigationContext.investigation, investigationPrepared.selection);
  const { canonical: investigationCanonical, sha256: investigationSha } = await import(
    pathToFileURL(join(installed, 'dist/files.js')).href
  );
  const investigationOperation = randomUUID(),
    investigationSession = randomUUID();
  const investigationDirectory = join(
    workItemWorkspace,
    '.clinx/browser-host-operations/parallel',
    investigationOperation,
  );
  await mkdir(investigationDirectory, { recursive: true });
  const investigationReport = {
    version: 1,
    kind: 'clinx-investigation',
    taskId: 'parallel',
    basisDigest: investigationContext.digest,
    summary: 'The original recovery question requires a business choice.',
    findings: [
      {
        questionIndex: 0,
        classification: 'decision',
        answer: 'Both recovery policies are possible for the original fixture.',
        impact: 'This determines whether an uncertain action is retained.',
        citations: [
          {
            source: 'main',
            path: 'src/input.txt',
            sha256: investigationSha(await readFile(join(workItemWorkspace, 'src/input.txt'))),
          },
        ],
        options: [
          {
            id: 'retain',
            label: 'Retain the pending action',
            tradeoff: 'Show its unconfirmed state',
          },
          {
            id: 'discard',
            label: 'Return to the confirmed state',
            tradeoff: 'The user may repeat the action',
          },
        ],
        recommendation: {
          option: 'retain',
          reason: 'Preserve the action while clearly marking uncertainty',
        },
      },
      {
        questionIndex: 1,
        classification: 'decision',
        answer: 'The optional reminder has no business-selected delay in this fixture.',
        impact: 'Only the reminder owner can supply its intended delay.',
        citations: [],
        input: {
          kind: 'number',
          label: 'Reminder delay',
          unit: 'minutes',
          minimum: 0,
          maximum: 240,
          integer: true,
        },
      },
      {
        questionIndex: 2,
        classification: 'decision',
        answer: 'The reminder label is deliberately unspecified in this fixture.',
        impact: 'Record the exact short label selected by its owner.',
        citations: [],
        input: { kind: 'text', label: 'Reminder label' },
      },
    ],
  };
  const investigationRequest = {
    version: 1,
    taskId: 'parallel',
    input: {
      id: investigationOperation,
      session: investigationSession,
      locale: 'en',
      purpose: 'investigate',
      investigation: investigationPrepared.selection,
      focus: 'discover',
      expectedDigest: investigationContext.digest,
      nativeDigest: 'b'.repeat(64),
    },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: workItemWorkspace,
    continuationDigest: investigationSha(investigationContext.markdown),
    socket: { path: join(workItemWorkspace, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
  };
  const investigationRequestDigest = investigationSha(investigationCanonical(investigationRequest));
  const investigationOutput =
    JSON.stringify({
      version: 1,
      id: investigationOperation,
      taskId: 'parallel',
      requestDigest: investigationRequestDigest,
      threadId: investigationSession,
      turnId: 'installed-investigation-fixture',
      recordedAt: '2026-01-01T00:01:00Z',
      messages: [
        {
          id: 'installed-investigation-answer',
          phase: 'final_answer',
          text: '```clinx-investigation\n' + JSON.stringify(investigationReport) + '\n```',
          truncated: false,
        },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    }) + '\n';
  await writeFile(
    join(investigationDirectory, 'request.json'),
    JSON.stringify(investigationRequest),
  );
  await writeFile(join(investigationDirectory, 'continuation.md'), investigationContext.markdown);
  await writeFile(join(investigationDirectory, 'output.json'), investigationOutput);
  await writeFile(
    join(investigationDirectory, 'result.json'),
    JSON.stringify({
      version: 1,
      id: investigationOperation,
      taskId: 'parallel',
      requestDigest: investigationRequestDigest,
      state: 'completed',
      finishedAt: '2026-01-01T00:01:00Z',
      turn: 'installed-investigation-fixture',
      error: null,
      outputDigest: investigationSha(investigationOutput),
    }),
  );
  const investigationRead = await (
    await fetch(investigationEndpoint + '/' + investigationOperation, { headers })
  ).json();
  assert.equal(investigationRead.current, 'current');
  assert.equal(investigationRead.recordedDecisions.state, 'none');
  assert.equal(investigationRead.inheritedDecisions.state, 'none');
  assert.equal(investigationRead.citations[0].state, 'current');
  const previousInvestigation = {
    operation: investigationOperation,
    reportDigest: investigationRead.reportDigest,
  };
  // A separate consumer process imports only the installed package. Its literal
  // reader captures real local bytes without adopting any waiting business choice.
  const installedReadPlan = {
    version: 1,
    kind: 'clinx-investigation-read-plan',
    taskId: 'parallel',
    basisDigest: investigationReport.basisDigest,
    investigation: investigationPrepared.selection,
    origin: previousInvestigation,
    steps: [
      {
        id: 'original-input',
        questionIndices: [0],
        read: { capability: 'local-file', source: 'main', path: 'src/input.txt' },
        requiresDecisions: [],
        basis: investigationReport.findings[0].citations,
        reason: 'Inspect the literal original input without choosing a recovery policy',
        expectedEvidence: 'The exact source text and its content hash',
        stopWhen: 'One bounded source file has a retained receipt',
      },
    ],
  };
  const installedReadProbe = JSON.parse(
    run(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
          import assert from 'node:assert/strict';
          import { readFile, readdir } from 'node:fs/promises';
          import { join } from 'node:path';
          const { parseInvestigationReadPlan, executeInvestigationRead, inspectInvestigationRead } =
            await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/investigation-reader.js')).href)});
          const { openWorkspace } =
            await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/workspace.js')).href)});
          const { readTask } =
            await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/task.js')).href)});
          const { canonical, sha256 } =
            await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/files.js')).href)});
          const consumer = ${JSON.stringify(workItemWorkspace)};
          const contract = join(consumer, 'clinx/tasks/parallel/contract.json');
          const before = await readFile(contract);
          const source = await readFile(join(consumer, 'src/input.txt'));
          const plan = parseInvestigationReadPlan(${JSON.stringify(JSON.stringify(installedReadPlan))});
          const { taskDigest } = await readTask(await openWorkspace(consumer), 'parallel');
          const input = {
            id: ${JSON.stringify(randomUUID())},
            delegation: ${JSON.stringify(randomUUID())},
            plan,
            planDigest: sha256(canonical(plan)),
            stepId: 'original-input',
            expectedTaskDigest: taskDigest,
            maximumBytes: source.length,
          };
          const captured = await executeInvestigationRead(consumer, 'parallel', input);
          assert.equal(captured.state, 'completed');
          assert.equal(captured.receipt.target.path, 'src/input.txt');
          assert.equal(captured.receipt.content.sha256, sha256(source));
          assert.equal(captured.receipt.content.bytes, source.length);
          assert.deepEqual(await readFile(join(consumer, captured.contentPath)), source);
          const inspected = await inspectInvestigationRead(consumer, 'parallel', input.delegation, input.id);
          assert.deepEqual(inspected, captured);
          assert.deepEqual(await executeInvestigationRead(consumer, 'parallel', input), captured);
          assert.deepEqual(await readFile(contract), before);
          assert.ok(!(await readdir(join(consumer, '.clinx'))).includes('runs'));
          console.log(JSON.stringify({
            state: captured.state,
            receiptDigest: captured.receiptDigest,
            contentSha256: captured.receipt.content.sha256,
            bytes: captured.receipt.content.bytes,
          }));
        `,
      ],
      temp,
    ),
  );
  assert.equal(installedReadProbe.state, 'completed');
  assert.match(installedReadProbe.receiptDigest, /^[a-f0-9]{64}$/);
  assert.equal(
    installedReadProbe.contentSha256,
    investigationReport.findings[0].citations[0].sha256,
  );
  assert.equal(installedReadProbe.bytes, Buffer.byteLength('original fixture'));
  const disabledInquiry = await fetch(url.origin + '/api/requirement-inquiries', {
    method: 'POST',
    headers,
    body: JSON.stringify({}),
  });
  assert.equal(disabledInquiry.status, 403);
  assert.equal(
    (await disabledInquiry.json()).error,
    'Requirement inquiry is disabled or the request origin is missing',
  );
  const installedInquiryProbe = JSON.parse(
    run(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
    import assert from 'node:assert/strict';
    const { requirementInquiries, requirementInquiryAvailability } = await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/requirement-inquiry.js')).href)});
    const { investigationDelegations } = await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/investigation-delegation.js')).href)});
    const connection = { enabled: () => false, turns: () => { throw Error('No native access expected'); } };
    const child = investigationDelegations(${JSON.stringify(workItemWorkspace)}, connection);
    const inquiry = requirementInquiries(${JSON.stringify(workItemWorkspace)}, connection, child);
    const view = await inquiry.summary('parallel');
    assert.deepEqual(view, { requirementInquiry: null, requirementInquiryIssue: null });
    assert.equal(requirementInquiryAvailability({ input: {}, native: {} }).available, false);
    await inquiry.stop(); await child.stop();
    console.log(JSON.stringify({ noNativeAccess: true, view }));
  `,
      ],
      temp,
    ),
  );
  assert.equal(installedInquiryProbe.noNativeAccess, true);
  // Exercise post-repair verification through the installed server. The fixture
  // supplies an original local native protocol; all combined work and checks use
  // installed modules against its separate workspace.
  const repairCleanups = [];
  const { repairFixture: installedRepairFixture, until: repairUntil } = await import(
    pathToFileURL(join(root, 'test/feedback-repair-fixture.mjs')).href
  );
  const repairScenario = await installedRepairFixture({
    after: (cleanup) => repairCleanups.push(cleanup),
  });
  let repairServer;
  try {
    repairServer = await installedStartReview(repairScenario.root, 'change', {
      allowFeedback: true,
      allowHostTurns: true,
      allowChecks: true,
      codexSocket: repairScenario.socket,
    });
    const repairUrl = new URL(repairServer.url);
    const repairHeaders = {
      Authorization: 'Bearer ' + new URLSearchParams(repairUrl.hash.slice(1)).get('token'),
      Origin: repairUrl.origin,
      'Content-Type': 'application/json',
    };
    const repairApi = async (path, body) => {
      const response = await fetch(repairUrl.origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: repairHeaders,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.ok(response.ok, await response.clone().text());
      return response.json();
    };
    const repairInput = await repairScenario.input();
    const offer = await repairApi('/api/feedback-repairs/availability', {
      input: repairInput.input,
    });
    assert.equal(offer.verification.available, true);
    assert.equal(offer.verification.selection.executionBoundary, 'local-process');
    repairInput.verification = offer.verification.selection;
    await repairApi('/api/feedback-repairs', repairInput);
    const checkedRepair = await repairUntil(async () => {
      const result = await repairApi('/api/feedback-repairs/' + repairInput.id);
      return result.verification.state === 'finished' ? result : null;
    });
    assert.equal(checkedRepair.verification.delivery.receipt.verdict.decision, 'supported');
    assert.equal(checkedRepair.verification.delivery.receipt.verdict.applicability, 'current');
    assert.equal(checkedRepair.verification.work.id, repairInput.id);
    const checkedResult = await repairApi(
      '/api/results?' +
        new URLSearchParams({
          work: repairInput.id,
          execution: checkedRepair.verification.execution,
        }),
    );
    assert.equal(checkedResult.selection.execution, checkedRepair.verification.execution);
    assert.equal((await repairApi('/api/feedback/' + repairInput.input.id)).recordedState, 'open');
    assert.ok(
      (await repairApi('/api/host-work')).feedbackRepairs.records.some(
        (record) => record.id === repairInput.id,
      ),
    );
    await repairApi('/api/feedback-repairs', repairInput);
    assert.equal(repairScenario.state.starts, 2);
    await repairServer.stop();
    repairServer = await installedStartReview(repairScenario.root, 'change');
    const restoredUrl = new URL(repairServer.url);
    const restoredResponse = await fetch(
      restoredUrl.origin + '/api/feedback-repairs/' + repairInput.id,
      {
        headers: {
          Authorization: 'Bearer ' + new URLSearchParams(restoredUrl.hash.slice(1)).get('token'),
        },
      },
    );
    assert.equal(restoredResponse.status, 200);
    const restored = await restoredResponse.json();
    assert.equal(restored.verification.execution, checkedRepair.verification.execution);
    assert.equal(restored.verification.delivery.receipt.verdict.decision, 'supported');
    assert.equal(repairScenario.state.starts, 2);
  } finally {
    await repairServer?.stop();
    for (const cleanup of repairCleanups.reverse()) await cleanup();
  }
  // The installed coordinator must carry a failed local check into another
  // native round without asking a human to copy its receipt or restart work.
  const cycleCleanups = [];
  const cycleScenario = await installedRepairFixture(
    { after: (cleanup) => cycleCleanups.push(cleanup) },
    {
      editConfig(config) {
        config.checks[0].command = [
          process.execPath,
          '-e',
          `const fs=require('node:fs');fs.appendFileSync('.clinx/cycle-count','x');const ok=fs.readFileSync('src/input.txt','utf8')==='repaired';process.stdout.write('<testsuite tests="1" failures="'+(ok?0:1)+'"><testcase classname="C" name="works">'+(ok?'':'<failure message="selection missing"/>')+'</testcase></testsuite>');process.exitCode=ok?0:1;`,
        ];
      },
    },
  );
  let cycleServer;
  try {
    cycleServer = await installedStartReview(cycleScenario.root, 'change', {
      allowFeedback: true,
      allowHostTurns: true,
      allowChecks: true,
      codexSocket: cycleScenario.socket,
    });
    const url = new URL(cycleServer.url);
    const cycleApi = async (path, body) => {
      const response = await fetch(url.origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
          Origin: url.origin,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.ok(response.ok, await response.clone().text());
      return response.json();
    };
    const input = await cycleScenario.input();
    const offer = await cycleApi('/api/feedback-repairs/availability', { input: input.input });
    assert.equal(offer.repairPolicy.available, true);
    input.verification = offer.verification.selection;
    input.repairPolicy = offer.repairPolicy.selection;
    cycleScenario.state.hold = true;
    await cycleApi('/api/feedback-repairs', input);
    await repairUntil(() => cycleScenario.state.starts === 2);
    cycleScenario.complete();
    await repairUntil(() => cycleScenario.state.starts === 3);
    await writeFile(join(cycleScenario.root, 'src/input.txt'), 'repaired');
    cycleScenario.complete();
    const complete = await repairUntil(async () => {
      const result = await cycleApi('/api/feedback-repairs/' + input.id);
      return result.cycle?.state === 'finished' ? result : null;
    });
    assert.equal(complete.cycle.round, 2);
    assert.notEqual(complete.cycle.current.operationId, input.id);
    assert.equal(
      complete.cycle.current.verification.delivery.receipt.verdict.decision,
      'supported',
    );
    assert.equal(complete.cycle.current.verification.work.id, complete.cycle.current.operationId);
    assert.equal((await cycleApi('/api/feedback/' + input.input.id)).recordedState, 'open');
    assert.equal(await readFile(join(cycleScenario.root, '.clinx/cycle-count'), 'utf8'), 'xx');
    await cycleApi('/api/feedback-repairs', input);
    assert.equal(cycleScenario.state.starts, 3);
    await cycleServer.stop();
    const calls = cycleScenario.calls.length;
    cycleServer = await installedStartReview(cycleScenario.root, 'change');
    const restoredUrl = new URL(cycleServer.url);
    const response = await fetch(restoredUrl.origin + '/api/feedback-repairs/' + input.id, {
      headers: {
        Authorization: 'Bearer ' + new URLSearchParams(restoredUrl.hash.slice(1)).get('token'),
      },
    });
    assert.equal(response.status, 200);
    const restored = await response.json();
    assert.equal(restored.cycle.state, 'finished');
    assert.equal(restored.cycle.current.operationId, complete.cycle.current.operationId);
    assert.equal(cycleScenario.calls.length, calls);
    assert.equal(await readFile(join(cycleScenario.root, '.clinx/cycle-count'), 'utf8'), 'xx');
  } finally {
    await cycleServer?.stop();
    for (const cleanup of cycleCleanups.reverse()) await cleanup();
  }
  // The fixture supplies only an original socket protocol and its seed turn.
  // The new delivery, authorization, typed business answer, HTTP recovery and
  // linked verification use the installed package. The existing failed-check
  // repair remains intact, then an explicit answer unlocks the third round of
  // that same delivery. This is not a model or business acceptance evaluation.
  const deliveryCleanups = [],
    deliveredChecks = [],
    deliveredOperations = [];
  const { canonical: deliveryCanonical, sha256: deliverySha } = await import(
    pathToFileURL(join(installed, 'dist/files.js')).href
  );
  let deliveryInput, deliveredCheck, deliveredChild, deliveryCallbackError, deliveryServer;
  const deliveryScenario = await installedRepairFixture(
    { after: (cleanup) => deliveryCleanups.push(cleanup) },
    {
      mode: 'design',
      editConfig(config) {
        config.checks[0].command = [
          process.execPath,
          '-e',
          `const fs=require('node:fs');fs.appendFileSync('.clinx/installed-delivery-check-count','x');const ok=fs.readFileSync('src/input.txt','utf8')==='delivered-package-value'&&(!fs.existsSync('src/retention.txt')||fs.readFileSync('src/retention.txt','utf8')==='3');process.stdout.write('<testsuite tests="1" failures="'+(ok?0:1)+'"><testcase classname="C" name="works">'+(ok?'':'<failure message="saved value missing or retention incorrect"/>')+'</testcase></testsuite>');process.exitCode=ok?0:1;`,
        ];
      },
      async afterAcknowledgement({ root: workspace, state }) {
        if (state.starts === 1) return;
        try {
          assert.ok(deliveryInput, 'Only the explicitly started installed delivery may edit');
          const round = state.starts - 1;
          assert.ok(round >= 1 && round <= 3, 'All work stays inside the original three rounds');
          const folder = join(workspace, '.clinx/browser-host-operations/change'),
            pending = [];
          for (const id of await readdir(folder)) {
            try {
              await readFile(join(folder, id, 'result.json'));
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              pending.push(JSON.parse(await readFile(join(folder, id, 'request.json'), 'utf8')));
            }
          }
          assert.equal(pending.length, 1, 'The installed owner has exactly one current child');
          const request = pending[0];
          deliveredChild = request.input.id;
          deliveredOperations.push(request);
          const acknowledgement = await repairUntil(async () => {
            try {
              return JSON.parse(await readFile(join(folder, deliveredChild, 'ack.json'), 'utf8'));
            } catch (error) {
              if (error.code === 'ENOENT') return null;
              throw error;
            }
          });
          assert.equal(acknowledgement.turn, state.current.turn);
          await writeFile(
            join(workspace, 'src/input.txt'),
            round === 1 ? 'broken-package-value' : 'delivered-package-value',
          );
          if (round === 3) {
            const currentTask = JSON.parse(
                await readFile(join(workspace, 'clinx/tasks/change/contract.json'), 'utf8'),
              ),
              answer = currentTask.decisions.find((entry) => {
                const basis = JSON.parse(entry.basis);
                return (
                  basis.kind === 'clinx-delivery-decision' &&
                  basis.delivery === deliveryInput.id &&
                  basis.operation === deliveredOperations[1].input.id &&
                  basis.questionId === 'retention'
                );
              });
            assert.ok(answer, 'The successor consumes the explicitly saved original answer');
            const basis = JSON.parse(answer.basis);
            assert.equal(basis.value, 3);
            await writeFile(join(workspace, 'src/retention.txt'), String(basis.value));
          }
          const check = spawnSync(
            binary,
            ['verify', 'change', '--root', workspace, '--run', '--work', deliveredChild, '--json'],
            { cwd: temp, encoding: 'utf8', timeout: 120000 },
          );
          assert.equal(
            check.status,
            round === 1 ? 1 : 0,
            check.stderr || check.stdout || String(check.error),
          );
          deliveredCheck = JSON.parse(check.stdout);
          deliveredChecks.push(deliveredCheck);
          assert.equal(deliveredCheck.verdict.decision, round === 1 ? 'failed' : 'supported');
          const execution = JSON.parse(
            await readFile(
              join(
                workspace,
                '.clinx/review-operations/change',
                deliveredCheck.execution,
                'request.json',
              ),
              'utf8',
            ),
          );
          const report = {
            version: round === 2 ? 2 : 1,
            kind: 'clinx-delivery-progress',
            taskId: 'change',
            delivery: deliveryInput.id,
            operation: deliveredChild,
            basisDigest: request.input.expectedDigest,
            disposition: round === 1 ? 'continue' : round === 2 ? 'blocked' : 'review',
            summary:
              round === 1
                ? 'The installed CLI check failed because the saved value is missing.'
                : round === 2
                  ? 'The repaired value passes its check; the retention limit needs a business answer.'
                  : 'The explicit retention limit is applied and the installed CLI check passes.',
            remaining:
              round === 1
                ? ['Repair the known saved-value failure and run its check again.']
                : round === 2
                  ? ['Apply the explicit retention limit and verify the original saved value.']
                  : [],
            blockers:
              round === 2
                ? [
                    {
                      kind: 'decision',
                      description: 'Choose how many original saved selections are retained.',
                      decision: {
                        id: 'retention',
                        question: 'How many saved selections should remain available?',
                        impact: 'Sets the bounded retention count for the original behavior.',
                        citations: [
                          {
                            source: 'main',
                            path: 'src/input.txt',
                            sha256: deliverySha(await readFile(join(workspace, 'src/input.txt'))),
                          },
                        ],
                        input: {
                          kind: 'number',
                          label: 'Retention count',
                          unit: 'selections',
                          minimum: 1,
                          maximum: 5,
                          integer: true,
                        },
                      },
                    },
                  ]
                : [],
            verification: {
              execution: deliveredCheck.execution,
              requestDigest: deliverySha(deliveryCanonical(execution)),
            },
          };
          state.current.ws.send(
            JSON.stringify({
              method: 'item/completed',
              params: {
                threadId: state.session,
                turnId: state.current.turn,
                item: {
                  type: 'agentMessage',
                  id: 'installed-delivery-final-' + round,
                  phase: 'final_answer',
                  text:
                    'Original local engineering result\n\n```clinx-delivery-progress\n' +
                    JSON.stringify(report) +
                    '\n```',
                },
              },
            }),
          );
        } catch (error) {
          // Keep protocol completion observable; assert the actual failure in
          // the package test instead of rejecting an EventEmitter callback.
          deliveryCallbackError = error;
        }
      },
    },
  );
  try {
    const original = JSON.parse(await readFile(deliveryScenario.contractPath, 'utf8'));
    Object.assign(original, {
      intake: {
        text: 'Keep the selected value when reopening the original screen.',
        state: 'needs-review',
      },
      authority: ['Do not deploy or change shared configuration.'],
      nonGoals: ['No unrelated interface redesign.'],
      // Bind the existing source explicitly so the decision-only assertion
      // does not confuse normalizing implicit sources with widening scope.
      sources: ['main'],
    });
    await writeFile(deliveryScenario.contractPath, JSON.stringify(original, null, 2) + '\n');
    run('git', ['-c', 'core.hooksPath=/dev/null', 'init', '--quiet'], deliveryScenario.root);
    run(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        'add',
        'src',
        'clinx.config.json',
        'clinx/tasks/change/contract.json',
      ],
      deliveryScenario.root,
    );
    run(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Original Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'Original installed delivery fixture',
      ],
      deliveryScenario.root,
    );
    const contractBefore = await readFile(deliveryScenario.contractPath),
      startsBefore = deliveryScenario.calls.filter((call) => call.method === 'turn/start').length;
    deliveryServer = await installedStartReview(deliveryScenario.root, undefined, {
      allowHostTurns: true,
      allowTaskWrites: true,
      allowChecks: true,
      codexSocket: deliveryScenario.socket,
    });
    const deliveryApi = async (path, body, expectedStatus = 200) => {
      const url = new URL(deliveryServer.url),
        response = await fetch(url.origin + '/tasks/change/api/' + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
            Origin: url.origin,
            'Content-Type': 'application/json',
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        result = await response.json();
      assert.equal(response.status, expectedStatus, JSON.stringify(result));
      return result;
    };
    const prepared = await deliveryApi('deliveries/preview', {
      session: deliveryScenario.state.session,
      source: 'main',
      locale: 'zh-CN',
    });
    deliveryInput = prepared.delivery.input;
    assert.equal(deliveryInput.policy.maxRounds, 3);
    assert.deepEqual(await readFile(deliveryScenario.contractPath), contractBefore);
    assert.equal(deliveryScenario.state.starts, startsBefore, 'Preview does not dispatch');
    const started = await deliveryApi('deliveries', deliveryInput, 202);
    assert.equal(started.id, deliveryInput.id);
    const waitingForAnswer = await repairUntil(async () => {
      const view = await deliveryApi('deliveries/' + deliveryInput.id);
      if (['failed', 'unknown', 'stopped'].includes(view.state)) assert.fail(JSON.stringify(view));
      return view.ownerPresent && view.state === 'awaiting-decision' ? view : null;
    });
    assert.ifError(deliveryCallbackError);
    assert.equal(waitingForAnswer.nativeState, 'completed');
    assert.equal(waitingForAnswer.rounds.length, 2);
    assert.equal(waitingForAnswer.budget.roundsUsed, 2);
    assert.equal(waitingForAnswer.operation, deliveredOperations[1].input.id);
    assert.deepEqual(
      deliveredChecks.map((check) => check.verdict.decision),
      ['failed', 'supported'],
      'The original failed check is actually repaired before any business answer',
    );
    const decisionPath = 'deliveries/' + deliveryInput.id + '/decisions',
      decisionView = await deliveryApi(decisionPath),
      deliveryDirectory = join(
        deliveryScenario.root,
        '.clinx/delivery-delegations/change',
        deliveryInput.id,
      ),
      rootRequestBeforeAnswer = await readFile(join(deliveryDirectory, 'request.json')),
      configBeforeAnswer = await readFile(join(deliveryScenario.root, 'clinx.config.json')),
      contractBeforeAnswer = JSON.parse(await readFile(deliveryScenario.contractPath, 'utf8')),
      revisionsDirectory = join(deliveryScenario.root, 'clinx/tasks/change/revisions'),
      revisionsBeforeAnswer = await readdir(revisionsDirectory);
    assert.equal(decisionView.state, 'ready', JSON.stringify(decisionView));
    assert.equal(decisionView.writable, true);
    assert.equal(decisionView.delivery, deliveryInput.id);
    assert.equal(decisionView.requestDigest, waitingForAnswer.requestDigest);
    assert.equal(decisionView.operation, waitingForAnswer.operation);
    assert.equal(decisionView.progressDigest, waitingForAnswer.decisionRequest.progressDigest);
    assert.equal(decisionView.basisDigest, waitingForAnswer.decisionRequest.basisDigest);
    assert.equal(decisionView.questions.length, 1);
    assert.equal(decisionView.questions[0].id, 'retention');
    assert.deepEqual(decisionView.questions[0].input, {
      kind: 'number',
      label: 'Retention count',
      unit: 'selections',
      minimum: 1,
      maximum: 5,
      integer: true,
    });
    assert.equal(decisionView.questions[0].recommendation, undefined);
    const answerInput = {
      version: 1,
      id: randomUUID(),
      delivery: deliveryInput.id,
      requestDigest: decisionView.requestDigest,
      operation: decisionView.operation,
      progressDigest: decisionView.progressDigest,
      expectedBasisDigest: decisionView.basisDigest,
      expectedConfigDigest: decisionView.configDigest,
      expectedContractDigest: decisionView.contractDigest,
      choices: [{ questionId: 'retention', value: 3 }],
    };
    const submissionPath = decisionPath + '?submission=' + answerInput.id,
      absentAnswer = await deliveryApi(submissionPath);
    assert.equal(absentAnswer.state, 'absent');
    assert.equal(absentAnswer.id, answerInput.id);
    assert.equal((await deliveryApi(decisionPath)).state, 'ready');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(
      deliveryScenario.calls.filter((call) => call.method === 'turn/start').length,
      startsBefore + 2,
      'Reading questions and waiting without an answer never dispatches a successor',
    );
    assert.equal((await deliveryApi('deliveries/' + deliveryInput.id)).state, 'awaiting-decision');
    assert.deepEqual(
      JSON.parse(await readFile(deliveryScenario.contractPath, 'utf8')),
      contractBeforeAnswer,
      'Question display never records a recommendation or a user decision',
    );
    const savedAnswer = await deliveryApi(decisionPath, answerInput);
    assert.equal(savedAnswer.saved, true, JSON.stringify(savedAnswer));
    assert.equal(savedAnswer.alreadyRecorded, false);
    assert.equal(savedAnswer.acceptance, 'not-performed');
    assert.equal(savedAnswer.continuation.state, 'continued', JSON.stringify(savedAnswer));
    assert.equal(savedAnswer.id, answerInput.id);
    assert.deepEqual(savedAnswer.input, answerInput);
    const completedDelivery = await repairUntil(async () => {
      const view = await deliveryApi('deliveries/' + deliveryInput.id);
      if (['failed', 'unknown', 'stopped'].includes(view.state)) assert.fail(JSON.stringify(view));
      return !view.ownerPresent && view.state === 'awaiting-review' ? view : null;
    });
    assert.ifError(deliveryCallbackError);
    assert.equal(completedDelivery.operation, deliveredChild);
    assert.equal(completedDelivery.rounds.length, 3);
    assert.equal(completedDelivery.budget.roundsUsed, 3);
    assert.equal(completedDelivery.budget.roundsLimit, 3);
    assert.equal(completedDelivery.requestDigest, waitingForAnswer.requestDigest);
    assert.equal(completedDelivery.inputDigest, waitingForAnswer.inputDigest);
    assert.equal(completedDelivery.expiresAt, waitingForAnswer.expiresAt);
    assert.equal(completedDelivery.budget.expiresAt, waitingForAnswer.budget.expiresAt);
    assert.deepEqual(
      await readFile(join(deliveryDirectory, 'request.json')),
      rootRequestBeforeAnswer,
    );
    assert.deepEqual(
      completedDelivery.rounds.map((round) => round.operation),
      deliveredOperations.map((request) => request.input.id),
    );
    assert.equal(completedDelivery.firstOperation, deliveredOperations[0].input.id);
    assert.equal(deliveredOperations[1].input.previous.id, deliveredOperations[0].input.id);
    assert.equal(deliveredOperations[2].input.previous.id, deliveredOperations[1].input.id);
    assert.equal(deliveredChecks.length, 3);
    assert.equal(deliveredChecks[0].verdict.decision, 'failed');
    assert.equal(deliveredChecks[1].verdict.decision, 'supported');
    assert.equal(deliveredChecks[2].verdict.decision, 'supported');
    assert.equal(new Set(deliveredChecks.map((check) => check.execution)).size, 3);
    for (let index = 1; index < deliveredOperations.length; index++) {
      const previousRequest = deliveredOperations[index - 1],
        previousResult = JSON.parse(
          await readFile(
            join(
              deliveryScenario.root,
              '.clinx/browser-host-operations/change',
              previousRequest.input.id,
              'result.json',
            ),
            'utf8',
          ),
        ),
        round = JSON.parse(
          await readFile(
            join(deliveryDirectory, 'round-' + String(index + 1).padStart(2, '0') + '.json'),
            'utf8',
          ),
        ),
        expectedPrevious = {
          id: previousRequest.input.id,
          digest: deliverySha(
            deliveryCanonical({ request: previousRequest, result: previousResult }),
          ),
        };
      assert.equal(round.delivery, deliveryInput.id);
      assert.equal(round.requestDigest, completedDelivery.requestDigest);
      assert.deepEqual(round.previous, expectedPrevious);
      assert.deepEqual(deliveredOperations[index].input.previous, expectedPrevious);
      assert.equal(deliveredOperations[index].policyDigest, deliveredOperations[0].policyDigest);
      assert.equal(deliveredOperations[index].cwd, deliveredOperations[0].cwd);
      assert.deepEqual(deliveredOperations[index].socket, deliveredOperations[0].socket);
      if (index === 2) assert.deepEqual(round.decision, savedAnswer.reference);
      else assert.equal(round.decision, undefined);
    }
    assert.notEqual(deliveredOperations[2].taskDigest, deliveredOperations[1].taskDigest);
    assert.equal(completedDelivery.nativeState, 'completed');
    assert.equal(deliveredCheck.work.id, deliveredChild);
    assert.equal(
      await readFile(join(deliveryScenario.root, 'src/input.txt'), 'utf8'),
      'delivered-package-value',
    );
    const authorized = JSON.parse(await readFile(deliveryScenario.contractPath, 'utf8'));
    assert.deepEqual(
      { ...authorized, decisions: contractBeforeAnswer.decisions },
      contractBeforeAnswer,
      'Saving an answer only appends decisions; scope, authority, intake and consent stay exact',
    );
    assert.deepEqual(
      authorized.decisions.slice(0, contractBeforeAnswer.decisions.length),
      contractBeforeAnswer.decisions,
    );
    assert.equal(authorized.decisions.length, contractBeforeAnswer.decisions.length + 1);
    const answerBasis = JSON.parse(authorized.decisions.at(-1).basis);
    assert.equal(answerBasis.delivery, deliveryInput.id);
    assert.equal(answerBasis.submission, answerInput.id);
    assert.equal(answerBasis.questionId, 'retention');
    assert.equal(answerBasis.value, 3);
    assert.equal((await readdir(revisionsDirectory)).length, revisionsBeforeAnswer.length + 1);
    assert.deepEqual(
      await readFile(join(deliveryScenario.root, 'clinx.config.json')),
      configBeforeAnswer,
    );
    assert.equal(await readFile(join(deliveryScenario.root, 'src/retention.txt'), 'utf8'), '3');
    assert.equal(authorized.mode, 'implementation');
    for (const field of ['intake', 'authority', 'nonGoals', 'scope', 'sources'])
      assert.deepEqual(authorized[field], original[field]);
    assert.equal(
      authorized.intake.state,
      'needs-review',
      'Delivery does not certify requirement review',
    );
    const checkedResults = await deliveryApi('results?work=' + deliveredChild);
    assert.equal(checkedResults.selection.execution, deliveredCheck.execution);
    assert.equal(checkedResults.selection.receipt, deliveredCheck.receipt);
    assert.equal(checkedResults.delivery.receipt.verdict.decision, 'supported');
    assert.equal(checkedResults.delivery.receipt.verdict.applicability, 'current');
    const firstChild = deliveredOperations[0].input.id,
      firstWork = await deliveryApi('host-turns/' + firstChild),
      firstResults = await deliveryApi('results?work=' + firstChild);
    assert.equal(firstWork.state, 'completed');
    assert.equal(firstWork.request.input.id, firstChild);
    assert.ok(
      firstWork.output.messages.some(
        (message) =>
          message.phase === 'final_answer' && message.text.includes('clinx-delivery-progress'),
      ),
    );
    assert.equal(firstResults.selection.execution, deliveredChecks[0].execution);
    assert.equal(firstResults.selection.receipt, deliveredChecks[0].receipt);
    assert.equal(firstResults.delivery.receipt.verdict.applicability, 'stale');
    assert.equal(firstResults.delivery.receipt.verdict.decision, 'unresolved');
    assert.ok(
      firstResults.delivery.receipt.verdict.checks.some((check) => check.observation === 'fail'),
    );
    const callsAfterDelivery = deliveryScenario.calls.length;
    const revisionsAfterAnswer = await readdir(revisionsDirectory);
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal((await deliveryApi('deliveries', deliveryInput, 202)).id, completedDelivery.id);
      const repeatedAnswer = await deliveryApi(decisionPath, answerInput),
        recoveredAnswer = await deliveryApi(submissionPath);
      assert.equal(repeatedAnswer.saved, true);
      assert.equal(repeatedAnswer.alreadyRecorded, true);
      assert.deepEqual(repeatedAnswer.reference, savedAnswer.reference);
      assert.equal(recoveredAnswer.state, 'saved', JSON.stringify(recoveredAnswer));
      assert.equal(recoveredAnswer.id, answerInput.id);
      assert.deepEqual(recoveredAnswer.input, answerInput);
      assert.deepEqual(recoveredAnswer.reference, savedAnswer.reference);
      assert.equal(recoveredAnswer.inputDigest, savedAnswer.inputDigest);
    }
    assert.deepEqual(await readdir(revisionsDirectory), revisionsAfterAnswer);
    assert.deepEqual(JSON.parse(await readFile(deliveryScenario.contractPath, 'utf8')), authorized);
    assert.equal(
      deliveryScenario.calls.length,
      callsAfterDelivery,
      'Same delivery or answer submission never repeats native work',
    );
    assert.equal(
      deliveryScenario.calls.filter((call) => call.method === 'turn/start').length,
      startsBefore + 3,
    );
    assert.equal(
      await readFile(join(deliveryScenario.root, '.clinx/installed-delivery-check-count'), 'utf8'),
      'xxx',
    );
    await deliveryServer.stop();
    const callsBeforeRecovery = deliveryScenario.calls.length;
    const snapshot = async (directory = deliveryScenario.root) => {
      const files = [];
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) files.push(...(await snapshot(path)));
        else if (entry.isFile())
          files.push([
            path,
            createHash('sha256')
              .update(await readFile(path))
              .digest('hex'),
          ]);
        else throw new Error('Unexpected entry in the original installed delivery fixture');
      }
      return files.sort(([a], [b]) => a.localeCompare(b));
    };
    const filesBeforeRecovery = await snapshot();
    deliveryServer = await installedStartReview(deliveryScenario.root);
    for (let read = 0; read < 2; read++) {
      const recovered = await deliveryApi('deliveries/' + deliveryInput.id),
        current = await deliveryApi('deliveries/current'),
        work = await deliveryApi('host-work'),
        results = await deliveryApi('results?work=' + deliveredChild);
      assert.equal(recovered.state, 'awaiting-review');
      assert.equal(recovered.requestDigest, completedDelivery.requestDigest);
      assert.equal(recovered.inputDigest, completedDelivery.inputDigest);
      assert.equal(recovered.operation, deliveredChild);
      assert.deepEqual(recovered.rounds, completedDelivery.rounds);
      assert.equal(recovered.firstOperation, firstChild);
      assert.equal(recovered.budget.roundsUsed, 3);
      assert.equal(recovered.budget.roundsLimit, 3);
      assert.equal(recovered.expiresAt, waitingForAnswer.expiresAt);
      assert.equal(recovered.ownerPresent, false);
      assert.equal(recovered.advancing, false);
      assert.equal(current.delivery.id, completedDelivery.id);
      assert.equal(work.deliveryDelegation.id, completedDelivery.id);
      assert.equal(results.selection.execution, deliveredCheck.execution);
      assert.equal(results.selection.receipt, deliveredCheck.receipt);
      assert.equal(results.delivery.receipt.verdict.decision, 'supported');
      const recoveredAnswer = await deliveryApi(submissionPath);
      assert.equal(recoveredAnswer.state, 'saved', JSON.stringify(recoveredAnswer));
      assert.equal(recoveredAnswer.writable, false);
      assert.deepEqual(recoveredAnswer.input, answerInput);
      assert.deepEqual(recoveredAnswer.reference, savedAnswer.reference);
      assert.equal(recoveredAnswer.inputDigest, savedAnswer.inputDigest);
      const historical = await deliveryApi('host-turns/' + firstChild),
        historicalResults = await deliveryApi('results?work=' + firstChild);
      assert.equal(historical.state, 'completed');
      assert.deepEqual(historical.output, firstWork.output);
      assert.equal(historicalResults.selection.execution, deliveredChecks[0].execution);
      assert.equal(historicalResults.delivery.receipt.verdict.applicability, 'stale');
      assert.equal(historicalResults.delivery.receipt.verdict.decision, 'unresolved');
      assert.ok(
        historicalResults.delivery.receipt.verdict.checks.some(
          (check) => check.observation === 'fail',
        ),
      );
    }
    await deliveryApi('deliveries', deliveryInput, 403);
    await deliveryApi(decisionPath, answerInput, 403);
    await deliveryServer.stop();
    assert.equal(deliveryScenario.calls.length, callsBeforeRecovery);
    assert.equal(
      deliveryScenario.calls.filter((call) => call.method === 'turn/start').length,
      startsBefore + 3,
    );
    assert.deepEqual(
      await snapshot(),
      filesBeforeRecovery,
      'Read-only reopening must preserve all originals',
    );
  } finally {
    await deliveryServer?.stop();
    for (const cleanup of deliveryCleanups.reverse()) await cleanup();
  }
  // Exercise an actual owner-process loss separately from the three-round
  // failure/repair/answer cycle above. Only the installed review is the owner;
  // the original fixture supplies socket messages, not model execution.
  const recoveryCleanups = [];
  let recoveryServer, recoveryCallbackError;
  const recoveryScenario = await installedRepairFixture(
    { after: (cleanup) => recoveryCleanups.push(cleanup) },
    {
      mode: 'design',
      async afterAcknowledgement({ root: workspace, state }) {
        if (state.starts === 1) return;
        try {
          const folder = join(workspace, '.clinx/browser-host-operations/change'),
            pending = [];
          for (const id of await readdir(folder)) {
            try {
              await readFile(join(folder, id, 'result.json'));
            } catch (error) {
              if (error.code !== 'ENOENT') throw error;
              pending.push(JSON.parse(await readFile(join(folder, id, 'request.json'), 'utf8')));
            }
          }
          assert.equal(pending.length, 1);
          const request = pending[0];
          await repairUntil(async () => {
            try {
              return await readFile(join(folder, request.input.id, 'ack.json'));
            } catch (error) {
              if (error.code === 'ENOENT') return null;
              throw error;
            }
          });
          const contract = JSON.parse(
              await readFile(join(workspace, 'clinx/tasks/change/contract.json'), 'utf8'),
            ),
            authorization = JSON.parse(
              await readFile(
                join(
                  workspace,
                  'clinx/tasks/change/revisions',
                  contract.deliveryAuthorization.revision + '.json',
                ),
                'utf8',
              ),
            ),
            waiting = state.starts === 2,
            report = {
              version: 2,
              kind: 'clinx-delivery-progress',
              taskId: 'change',
              delivery: authorization.deliveryAuthorization.payload.input.deliveryId,
              operation: request.input.id,
              basisDigest: request.input.expectedDigest,
              disposition: waiting ? 'blocked' : 'review',
              summary: waiting
                ? 'Choose the original retention behavior.'
                : 'The saved answer is available in the successor.',
              remaining: waiting ? ['Apply the explicit retention choice.'] : [],
              blockers: waiting
                ? [
                    {
                      kind: 'decision',
                      description: 'Choose the retention behavior.',
                      decision: {
                        id: 'retention',
                        question: 'Keep the selection for a later visit?',
                        impact: 'Determines whether a later visit restores the selection.',
                        citations: [],
                        options: [
                          {
                            id: 'keep',
                            label: 'Keep until removed',
                            tradeoff: 'Later visits restore the selection.',
                          },
                          {
                            id: 'session',
                            label: 'Keep for this session',
                            tradeoff: 'Later visits begin without a selection.',
                          },
                        ],
                      },
                    },
                  ]
                : [],
            };
          if (!waiting) assert.equal(contract.decisions.at(-1).choice, 'Keep until removed');
          state.current.ws.send(
            JSON.stringify({
              method: 'item/completed',
              params: {
                threadId: state.session,
                turnId: state.current.turn,
                item: {
                  type: 'agentMessage',
                  id: 'installed-recovery-' + state.starts,
                  phase: 'final_answer',
                  text: '```clinx-delivery-progress\n' + JSON.stringify(report) + '\n```',
                },
              },
            }),
          );
        } catch (error) {
          recoveryCallbackError = error;
        }
      },
    },
  );
  const recoveryChildPath = join(temp, 'installed-decision-recovery-child.mjs');
  await writeFile(
    recoveryChildPath,
    `
import { startReview } from ${JSON.stringify(pathToFileURL(join(installed, 'dist/review.js')).href)};
const review = await startReview(process.argv[2], undefined, {
  allowHostTurns: true, allowTaskWrites: true, codexSocket: process.argv[3],
});
process.send({url: review.url});
process.on('message', async message => {
  if (message?.type === 'stop') { await review.stop(); process.exit(0); }
});
`,
  );
  async function launchInstalledRecovery() {
    const child = spawn(
      process.execPath,
      [recoveryChildPath, recoveryScenario.root, recoveryScenario.socket],
      {
        cwd: temp,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      },
    );
    let stderr = '';
    child.stderr.on('data', (bytes) => {
      stderr = (stderr + bytes).slice(-16384);
    });
    child.stdout.resume();
    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Installed recovery review did not start: ' + stderr));
      }, 10000);
      const cleanup = () => {
        clearTimeout(timer);
        child.off('message', message);
        child.off('error', error);
        child.off('exit', exit);
      };
      const message = (value) => {
        cleanup();
        resolve(value);
      };
      const error = (cause) => {
        cleanup();
        reject(cause);
      };
      const exit = (code, signal) => {
        cleanup();
        reject(new Error(`Installed review exited ${code}/${signal}: ${stderr}`));
      };
      child.on('message', message);
      child.on('error', error);
      child.on('exit', exit);
    });
    async function end(crash) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit'),
        timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        if (crash) child.kill('SIGKILL');
        else child.send({ type: 'stop' });
        const [code, signal] = await exited;
        if (crash) assert.equal(signal, 'SIGKILL');
        else assert.equal(code, 0, stderr);
      } finally {
        clearTimeout(timer);
      }
    }
    try {
      const message = await ready;
      assert.equal(typeof message.url, 'string');
      return { url: message.url, stop: () => end(false), crash: () => end(true) };
    } catch (error) {
      await end(true);
      throw error;
    }
  }
  try {
    const initialContract = JSON.parse(await readFile(recoveryScenario.contractPath, 'utf8'));
    Object.assign(initialContract, {
      intake: {
        text: 'Original requirement: restore the selection on a later visit.',
        state: 'needs-review',
      },
      authority: ['Do not deploy or change credentials.'],
      nonGoals: ['Do not migrate existing data.'],
      sources: ['main'],
    });
    await writeFile(recoveryScenario.contractPath, JSON.stringify(initialContract));
    run('git', ['init', '--quiet', recoveryScenario.root], temp);
    run(
      'git',
      ['add', 'src', 'clinx.config.json', 'clinx/tasks/change/contract.json'],
      recoveryScenario.root,
    );
    run(
      'git',
      [
        '-c',
        'user.name=Original Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        'commit',
        '-qm',
        'Original installed recovery fixture',
      ],
      recoveryScenario.root,
    );
    recoveryServer = await launchInstalledRecovery();
    const recoveryApi = async (path, body, expected = 200) => {
      const url = new URL(recoveryServer.url),
        response = await fetch(url.origin + '/tasks/change/api/' + path, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
            Origin: url.origin,
            'Content-Type': 'application/json',
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        result = await response.json();
      assert.equal(response.status, expected, JSON.stringify(result));
      return result;
    };
    const prepared = await recoveryApi('deliveries/preview', {
        session: recoveryScenario.state.session,
        source: 'main',
        locale: 'zh-CN',
      }),
      started = await recoveryApi('deliveries', prepared.delivery.input, 202),
      originalPath = 'deliveries/' + started.id,
      waiting = await repairUntil(async () => {
        const view = await recoveryApi(originalPath);
        if (['failed', 'unknown', 'stopped'].includes(view.state))
          assert.fail(JSON.stringify(view));
        return view.state === 'awaiting-decision' ? view : null;
      });
    assert.ifError(recoveryCallbackError);
    const question = await recoveryApi(originalPath + '/decisions'),
      answer = {
        version: 1,
        id: randomUUID(),
        delivery: started.id,
        requestDigest: question.requestDigest,
        operation: question.operation,
        progressDigest: question.progressDigest,
        expectedBasisDigest: question.basisDigest,
        expectedConfigDigest: question.configDigest,
        expectedContractDigest: question.contractDigest,
        choices: [{ questionId: 'retention', option: 'keep' }],
      },
      requestPath = join(
        recoveryScenario.root,
        '.clinx/delivery-delegations/change',
        started.id,
        'request.json',
      ),
      originalRequest = await readFile(requestPath),
      beforeAnswer = JSON.parse(await readFile(recoveryScenario.contractPath, 'utf8')),
      starts = recoveryScenario.state.starts;
    await recoveryServer.crash();
    recoveryServer = await launchInstalledRecovery();
    const unanswered = await recoveryApi(originalPath);
    assert.equal(unanswered.ownerPresent, false);
    assert.equal(unanswered.state, 'awaiting-decision');
    assert.equal(unanswered.continuation, null);
    const saved = await recoveryApi(originalPath + '/decisions', answer),
      view = await recoveryApi(originalPath),
      work = await recoveryApi('host-turns/' + waiting.operation),
      selection = {
        delivery: started.id,
        requestDigest: waiting.requestDigest,
        operation: waiting.operation,
        digest: work.continuationBasis.digest,
      };
    assert.equal(saved.saved, true);
    assert.equal(saved.continuation.state, 'not-active');
    assert.equal(view.ownerPresent, false);
    assert.equal(view.advancing, false);
    assert.deepEqual(view.continuation, selection);
    assert.deepEqual(view.decisionResolution, {
      state: 'saved',
      operation: answer.operation,
      progressDigest: answer.progressDigest,
      basisDigest: answer.expectedBasisDigest,
      reference: saved.reference,
      current: true,
      issue: null,
    });
    assert.deepEqual(view.budget, waiting.budget);
    assert.equal(view.expiresAt, waiting.expiresAt);
    const afterAnswer = JSON.parse(await readFile(recoveryScenario.contractPath, 'utf8'));
    assert.deepEqual({ ...afterAnswer, decisions: beforeAnswer.decisions }, beforeAnswer);
    assert.equal(afterAnswer.decisions.length, beforeAnswer.decisions.length + 1);
    assert.equal(recoveryScenario.state.starts, starts, 'Offline save does not dispatch');
    await recoveryServer.crash();
    recoveryServer = await launchInstalledRecovery();
    const recovered = await recoveryApi(originalPath + '/decisions?submission=' + answer.id);
    assert.equal(recovered.state, 'saved');
    assert.deepEqual(recovered.reference, saved.reference);
    assert.deepEqual((await recoveryApi(originalPath)).continuation, selection);
    const nextPreview = await recoveryApi('deliveries/preview', { continuation: selection });
    assert.notEqual(nextPreview.delivery.input.id, started.id);
    assert.deepEqual(nextPreview.input.previous, work.continuationBasis);
    assert.deepEqual(nextPreview.delivery.input.continuation, selection);
    assert.equal(nextPreview.input.session, recoveryScenario.state.session);
    assert.equal(nextPreview.input.allowLoad, undefined);
    assert.equal(recoveryScenario.state.starts, starts, 'Preview does not dispatch');
    assert.deepEqual(
      JSON.parse(await readFile(recoveryScenario.contractPath, 'utf8')),
      afterAnswer,
    );
    const next = await recoveryApi('deliveries', nextPreview.delivery.input, 202),
      complete = await repairUntil(async () => {
        const current = await recoveryApi('deliveries/' + next.id);
        if (['failed', 'unknown', 'stopped'].includes(current.state))
          assert.fail(JSON.stringify(current));
        return current.state === 'awaiting-review' && !current.ownerPresent ? current : null;
      });
    assert.ifError(recoveryCallbackError);
    const successor = await recoveryApi('host-turns/' + complete.operation),
      successorRequest = JSON.parse(
        await readFile(
          join(
            recoveryScenario.root,
            '.clinx/delivery-delegations/change',
            next.id,
            'request.json',
          ),
          'utf8',
        ),
      );
    assert.deepEqual(successor.request.input.previous, work.continuationBasis);
    assert.equal(
      Date.parse(successorRequest.expiresAt) - Date.parse(successorRequest.createdAt),
      20 * 60 * 1000,
    );
    assert.notEqual(
      successorRequest.input.authorization.submission,
      beforeAnswer.deliveryAuthorization.revision,
    );
    assert.equal(recoveryScenario.state.starts, starts + 1);
    await recoveryApi('deliveries', nextPreview.delivery.input, 202);
    assert.equal(
      recoveryScenario.state.starts,
      starts + 1,
      'Repeated new start never dispatches twice',
    );
    assert.deepEqual(await readFile(requestPath), originalRequest);
    const historical = await recoveryApi(originalPath);
    assert.equal(historical.expiresAt, waiting.expiresAt);
    assert.deepEqual(historical.budget, waiting.budget);
    assert.equal(
      historical.decisionResolution.current,
      false,
      'New consent does not rewrite the old answer basis',
    );
  } finally {
    await recoveryServer?.stop();
    for (const cleanup of recoveryCleanups.reverse()) await cleanup();
  }
  // Original protocol-only fixture material is created for this package run.
  // Both the live coordinator and the separate read-only consumer import the
  // installed package; no private or pre-existing inquiry archive is required.
  const inquiryCleanups = [];
  const { inquiryFixture: installedInquiryFixture } = await import(
    pathToFileURL(join(root, 'test/requirement-inquiry-fixture.mjs')).href
  );
  const inquiryScenario = await installedInquiryFixture({
    after: (cleanup) => inquiryCleanups.push(cleanup),
  });
  let inquiryServer;
  try {
    inquiryServer = await installedStartReview(inquiryScenario.root, undefined, {
      allowHostTurns: true,
      codexSocket: inquiryScenario.endpoint.path,
    });
    const inquiryUrl = new URL(inquiryServer.url);
    const inquiryHeaders = {
      Authorization: 'Bearer ' + new URLSearchParams(inquiryUrl.hash.slice(1)).get('token'),
      Origin: inquiryUrl.origin,
      'Content-Type': 'application/json',
    };
    const previewResponse = await fetch(
      inquiryUrl.origin + '/tasks/change/api/host-turns/preview',
      {
        method: 'POST',
        headers: inquiryHeaders,
        body: JSON.stringify({
          session: inquiryScenario.session,
          locale: 'en',
          purpose: 'requirement',
        }),
      },
    );
    assert.equal(previewResponse.status, 200);
    const inquiryInput = {
      version: 1,
      kind: 'clinx-requirement-inquiry',
      id: randomUUID(),
      expectedPreview: (await previewResponse.json()).input,
    };
    const startResponse = await fetch(
      inquiryUrl.origin + '/tasks/change/api/requirement-inquiries',
      {
        method: 'POST',
        headers: inquiryHeaders,
        body: JSON.stringify(inquiryInput),
      },
    );
    assert.equal(startResponse.status, 202, await startResponse.text());
    const completedInquiry = await inquiryScenario.terminal(inquiryServer.owner, inquiryInput.id);
    assert.equal(completedInquiry.state, 'completed', JSON.stringify(completedInquiry));
    assert.equal(completedInquiry.budget.nativeTurnsUsed, 5);
    assert.ok(completedInquiry.delegation);
    await inquiryServer.stop();
    const nativeCalls = inquiryScenario.calls.length;
    const installedInquiryHistory = JSON.parse(
      run(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
      import assert from 'node:assert/strict';
      import { readFile, readdir } from 'node:fs/promises';
      import { join, relative } from 'node:path';
      import { createHash } from 'node:crypto';
      const { startReview } = await import(${JSON.stringify(pathToFileURL(join(installed, 'dist/review.js')).href)});
      const workspace = ${JSON.stringify(inquiryScenario.root)};
      const expected = ${JSON.stringify(completedInquiry)};
      async function snapshot(directory = workspace) {
        const files = [];
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) files.push(...await snapshot(path));
          else if (entry.isFile()) files.push([relative(workspace, path), createHash('sha256').update(await readFile(path)).digest('hex')]);
          else throw Error('Unexpected entry in the original package fixture');
        }
        return files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
      }
      const before = await snapshot();
      const server = await startReview(workspace);
      try {
        const url = new URL(server.url);
        const headers = { Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'), Origin: url.origin };
        const get = async path => {
          const response = await fetch(url.origin + '/tasks/change/api/' + path, { headers });
          assert.equal(response.status, 200);
          return response.json();
        };
        for (let read = 0; read < 2; read++) {
          const work = await get('host-work');
          const turns = await get('host-turns');
          const inquiry = await get('requirement-inquiries/' + expected.id);
          assert.equal(work.requirementInquiryIssue, null);
          assert.deepEqual(work.requirementInquiry, inquiry);
          assert.deepEqual(turns.requirementInquiry, inquiry);
          assert.equal(inquiry.id, expected.id);
          assert.equal(inquiry.inputDigest, expected.inputDigest);
          assert.equal(inquiry.state, 'completed');
          assert.equal(inquiry.ownerPresent, false);
          assert.equal(inquiry.advancing, false);
          assert.deepEqual(inquiry.latestReport, expected.latestReport);
          assert.deepEqual(inquiry.delegation, expected.delegation);
          assert.equal(inquiry.budget.nativeTurnsUsed, 5);
          assert.equal(inquiry.budget.nativeTurnsLimit, 6);
          assert.equal(inquiry.budget.expiresAt, expected.budget.expiresAt);
          assert.equal(inquiry.preludeOperations.length, 2);
          const members = work.records.filter(record => record.inquiry?.id === inquiry.id);
          assert.equal(members.length, 5);
          assert.deepEqual(members.map(record => record.inquiry.stage).sort(), ['analysis', 'investigate', 'plan', 'plan', 'requirement']);
          assert.ok(members.every(record => record.inquiry.inputDigest === inquiry.inputDigest && record.observation === 'recorded' && !record.connected));
          for (const operation of inquiry.preludeOperations)
            assert.equal(members.find(record => record.id === operation.id)?.requestDigest, operation.requestDigest);
          for (const member of members.filter(record => ['plan', 'analysis'].includes(record.inquiry.stage))) {
            assert.equal(member.delegation.id, inquiry.delegation.id);
            assert.equal(member.delegation.requestDigest, inquiry.delegation.requestDigest);
          }
        }
      } finally { await server.stop(); }
      assert.deepEqual(await snapshot(), before);
      console.log(JSON.stringify({ state: 'completed', members: 5, readOnlyOwner: true, unchangedFiles: before.length }));
    `,
        ],
        temp,
      ),
    );
    assert.equal(installedInquiryHistory.readOnlyOwner, true);
    assert.equal(installedInquiryHistory.members, 5);
    assert.ok(installedInquiryHistory.unchangedFiles > 0);
    await new Promise(setImmediate);
    assert.equal(
      inquiryScenario.calls.length,
      nativeCalls,
      'reading installed history must not dispatch or resume native work',
    );
  } finally {
    await inquiryServer?.stop();
    for (const cleanup of inquiryCleanups.reverse()) await cleanup();
  }
  const delegationEndpoint = url.origin + '/api/investigation-delegations';
  const nativeOperationsBeforeDelegation = await readdir(
    join(workItemWorkspace, '.clinx/browser-host-operations/parallel'),
  );
  const delegationAvailability = await fetch(
    delegationEndpoint +
      '?' +
      new URLSearchParams({
        operation: investigationOperation,
        reportDigest: investigationRead.reportDigest,
      }),
    { headers },
  );
  assert.equal(delegationAvailability.status, 200);
  assert.deepEqual(await delegationAvailability.json(), {
    available: false,
    current: null,
    note: 'Requires a current design investigation, remaining technical questions and an enabled native connection.',
  });
  assert.equal(
    (await fetch(delegationEndpoint + '?operation=' + investigationOperation, { headers })).status,
    400,
  );
  const disabledDelegation = await fetch(delegationEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      id: randomUUID(),
      operation: investigationOperation,
      expectedReportDigest: investigationRead.reportDigest,
    }),
  });
  assert.equal(disabledDelegation.status, 403);
  assert.equal(
    (await disabledDelegation.json()).error,
    'Automatic investigation is disabled or the request origin is missing',
  );
  assert.deepEqual(
    await readdir(join(workItemWorkspace, '.clinx/browser-host-operations/parallel')),
    nativeOperationsBeforeDelegation,
  );
  const investigationContinuation = JSON.parse(
    run(
      binary,
      [
        '--root',
        workItemWorkspace,
        'task',
        'handoff',
        'parallel',
        '--purpose',
        'investigate',
        '--investigation',
        JSON.stringify(investigationPrepared.selection),
        '--investigation-previous',
        JSON.stringify(previousInvestigation),
      ],
      temp,
    ),
  );
  assert.deepEqual(investigationContinuation.investigationPrevious, previousInvestigation);
  assert.equal(
    investigationContinuation.snapshot.previousInvestigation.reportDigest,
    investigationRead.reportDigest,
  );
  assert.deepEqual(
    investigationContinuation.snapshot.previousInvestigation.citations,
    investigationRead.citations,
  );
  const rejectedPreviousInvestigation = spawnSync(
    binary,
    [
      '--root',
      workItemWorkspace,
      'task',
      'handoff',
      'parallel',
      '--purpose',
      'investigate',
      '--investigation',
      JSON.stringify(investigationPrepared.selection),
      '--investigation-previous',
      JSON.stringify({ ...previousInvestigation, reportDigest: 'f'.repeat(64) }),
      '--json',
    ],
    { cwd: temp, encoding: 'utf8', timeout: 30000 },
  );
  assert.equal(rejectedPreviousInvestigation.status, 3);
  assert.match(
    rejectedPreviousInvestigation.stderr + rejectedPreviousInvestigation.stdout,
    /Previous investigation report digest does not match/,
  );
  const investigationIndex = await (await fetch(url.origin + '/api/host-work', { headers })).json();
  assert.equal(investigationIndex.investigationSummary.state, 'available');
  assert.equal(investigationIndex.investigationSummary.operation, investigationOperation);
  assert.equal(investigationIndex.investigationSummary.sourceReview, 'not-performed');
  assert.equal(investigationIndex.investigationSummary.choiceState, 'none');
  const explicitChoice = {
    expectedReportDigest: investigationRead.reportDigest,
    expectedConfigDigest: investigationRead.configDigest,
    expectedContractDigest: investigationRead.contractDigest,
    choices: [
      { questionIndex: 0, option: 'discard' },
      { questionIndex: 1, value: 0 },
      { questionIndex: 2, value: ' quiet mode ' },
    ],
  };
  const decisionBasisModule = pathToFileURL(
    join(installed, 'dist/investigation-decision-basis.js'),
  ).href;
  // Exercise the installed revision proof in a separate process outside the
  // checkout. This proof does not start or resume a native owner.
  const retainedDecisionBasis = JSON.parse(
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { captureInvestigationDecisionBasis } = await import(${JSON.stringify(decisionBasisModule)});
        const basis = await captureInvestigationDecisionBasis(
          ${JSON.stringify(workItemWorkspace)}, 'parallel',
          ${JSON.stringify(previousInvestigation)}, ${JSON.stringify(investigationPrepared.selection)});
        process.stdout.write(JSON.stringify(basis));`,
      ],
      temp,
    ),
  );
  const choiceResponse = await fetch(
    investigationEndpoint + '/' + investigationOperation + '/decisions',
    { method: 'POST', headers, body: JSON.stringify(explicitChoice) },
  );
  assert.equal(
    choiceResponse.status,
    200,
    choiceResponse.status === 200 ? '' : await choiceResponse.text(),
  );
  const savedChoices = await choiceResponse.json();
  assert.equal(savedChoices.alreadyRecorded, false);
  assert.equal(savedChoices.decisionContinuation.state, 'not-owned');
  assert.deepEqual(savedChoices.decisions, explicitChoice.choices);
  assert.ok(savedChoices.decisionIntent);
  assert.equal(savedChoices.decisionIntent.intent.target.kind, 'manual');
  assert.equal(savedChoices.decisionIntentIssue, null);
  assert.equal(savedChoices.decisionRebind.valid, true);
  const intentModule = pathToFileURL(join(installed, 'dist/work-decision-intent.js')).href;
  // An ownerless manual answer retains a committed revision but cannot be
  // rebound to an invented native investigation authority.
  const installedDecisionProof = JSON.parse(
    run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
        const { rebindInvestigationDecisions } = await import(${JSON.stringify(decisionBasisModule)});
        const { readWorkDecisionIntent } = await import(${JSON.stringify(intentModule)});
        const root = ${JSON.stringify(workItemWorkspace)}, basis = ${JSON.stringify(retainedDecisionBasis)};
        const committed = await readWorkDecisionIntent(root, 'parallel', ${JSON.stringify(savedChoices.decisionIntent.reference.revision)});
        assert.deepEqual(committed, ${JSON.stringify(savedChoices.decisionIntent)});
        await assert.rejects(rebindInvestigationDecisions(root, basis, {
          sequence: 1, requestDigest: ${JSON.stringify('f'.repeat(64))},
          origin: ${JSON.stringify(previousInvestigation)},
          investigation: ${JSON.stringify(investigationPrepared.selection)}, input: ${JSON.stringify(explicitChoice)}
        }, committed), /does not bind this exact investigation claim/);
        process.stdout.write(JSON.stringify(committed));`,
      ],
      temp,
    ),
  );
  assert.deepEqual(installedDecisionProof, savedChoices.decisionIntent);
  assert.notEqual(installedDecisionProof.intent.nextTaskDigest, retainedDecisionBasis.taskDigest);
  const choiceReread = await (
    await fetch(investigationEndpoint + '/' + investigationOperation, { headers })
  ).json();
  assert.equal(choiceReread.recordedDecisions.state, 'recorded');
  assert.deepEqual(choiceReread.recordedDecisions.choices, explicitChoice.choices);
  assert.equal(choiceReread.current, 'changed');
  const answeredIndex = await (await fetch(url.origin + '/api/host-work', { headers })).json();
  assert.equal(answeredIndex.investigationSummary.choiceState, 'recorded');
  const nextContext = JSON.parse(
    run(binary, ['--root', workItemWorkspace, 'task', 'handoff', 'parallel'], temp),
  );
  assert.equal(nextContext.purpose, undefined);
  assert.match(nextContext.markdown, /Return to the confirmed state/);
  assert.ok(nextContext.snapshot.task.decisions.some((entry) => entry.basis.includes('"value":0')));
  assert.ok(
    nextContext.snapshot.task.decisions.some((entry) =>
      entry.basis.includes('"value":" quiet mode "'),
    ),
  );
  assert.ok(!(await readdir(join(workItemWorkspace, '.clinx'))).includes('runs'));
  assert.equal(
    (
      await fetch(
        endpoint + '/progress/submission?' + new URLSearchParams({ item: 'web', id: note.id }),
        { headers },
      )
    ).status,
    404,
  );
} finally {
  await workItemServer.stop();
}
// Requirement adoption exercises only the installed CLI, modules and HTTP server
// from a separate consumer workspace. The complete native archive is synthetic:
// no AI turn, repository command, implementation or acceptance is performed.
for (const module of [
  'requirement-proposal-archive',
  'requirement-proposals',
  'requirement-adoptions',
  'review-requirement-proposal-ui',
])
  for (const extension of ['.js', '.js.map'])
    assert.ok(
      pack.files.some((file) => file.path === `dist/${module}${extension}`),
      `Missing installed requirement module: ${module}${extension}`,
    );
for (const schema of [
  'requirement-proposal',
  'requirement-proposal-source',
  'requirement-proposal-adoption',
  'requirement-adoption-reference',
  'requirement-adoption-preview',
  'requirement-adoption-save',
  'requirement-investigation',
])
  assert.ok(
    pack.files.some((file) => file.path === `schemas/${schema}.schema.json`),
    `Missing installed requirement schema: ${schema}`,
  );
const requirementWorkspace = join(temp, 'requirement-consumer'),
  requirementContractPath = join(requirementWorkspace, 'clinx/tasks/requirement/contract.json'),
  requirementOriginal = {
    version: 1,
    id: 'requirement',
    title: 'Original summary request',
    outcome: 'Preserve the original request until understood',
    mode: 'design',
    scope: ['Original summary fixture'],
    authority: ['Inspect the declared source; do not implement or deploy.'],
    sources: ['main'],
    intake: {
      text: '  Show the account summary.\nKeep existing permission checks.  ',
      state: 'needs-review',
    },
    decisions: [{ question: 'Delay?', choice: '0', basis: 'Original explicit user answer.' }],
  };
await mkdir(join(requirementWorkspace, 'clinx/tasks/requirement'), { recursive: true });
await mkdir(join(requirementWorkspace, 'src'), { recursive: true });
await writeFile(join(requirementWorkspace, 'src/input.txt'), 'Original requirement source');
await writeFile(
  join(requirementWorkspace, 'clinx.config.json'),
  JSON.stringify({
    version: 1,
    name: 'requirement-consumer',
    sources: [{ id: 'main', path: '.', inputs: ['src'] }],
    checks: [],
  }),
);
await writeFile(requirementContractPath, JSON.stringify(requirementOriginal));
const { canonical: requirementCanonical, sha256: requirementSha } = await import(
    pathToFileURL(join(installed, 'dist/files.js')).href
  ),
  { parseRequirementProposal: installedRequirementParser } = await import(
    pathToFileURL(join(installed, 'dist/requirement-proposal-archive.js')).href
  ),
  requirementContext = JSON.parse(
    run(
      binary,
      [
        '--root',
        requirementWorkspace,
        'task',
        'handoff',
        'requirement',
        '--purpose',
        'requirement',
      ],
      temp,
    ),
  );
assert.equal(requirementContext.purpose, 'requirement');
assert.equal(requirementContext.focus, 'contract');
assert.equal(requirementContext.taskId, 'requirement');
assert.equal(requirementContext.snapshot.task.mode, 'design');
assert.equal(requirementContext.snapshot.task.intake.text, requirementOriginal.intake.text);
assert.match(requirementContext.markdown, /clinx-requirement-proposal/);
const requirementProposal = {
    version: 1,
    kind: 'clinx-requirement-proposal',
    taskId: 'requirement',
    basisDigest: requirementContext.digest,
    summary: 'Record the requested summary without extending the original authority',
    agreement: {
      title: 'Account summary',
      outcome: 'Show the requested account summary',
      scope: ['Account summary view'],
      invariants: ['Keep existing permission checks'],
      nonGoals: ['No implementation or deployment in this design task'],
    },
    questions: [],
    citations: [{ kind: 'intake', sha256: requirementSha(requirementOriginal.intake.text) }],
    decisionReferences: [],
    supports: ['title', 'outcome', 'scope', 'invariants', 'nonGoals'].map((field) => ({
      path: '/agreement/' + field,
      citations: [0],
      decisions: [],
    })),
  },
  requirementRaw =
    '```clinx-requirement-proposal\n' + JSON.stringify(requirementProposal) + '\n```',
  requirementOperation = randomUUID(),
  requirementSession = randomUUID(),
  requirementDirectory = join(
    requirementWorkspace,
    '.clinx/browser-host-operations/requirement',
    requirementOperation,
  ),
  requirementRequest = {
    version: 1,
    taskId: 'requirement',
    input: {
      id: requirementOperation,
      session: requirementSession,
      locale: 'en',
      purpose: 'requirement',
      focus: 'contract',
      expectedDigest: requirementContext.digest,
      nativeDigest: 'c'.repeat(64),
    },
    inheritedUserRequests: { version: 1, sources: [] },
    createdAt: '2026-01-01T00:00:00Z',
    cwd: requirementWorkspace,
    continuationDigest: requirementSha(requirementContext.markdown),
    socket: { path: join(requirementWorkspace, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
  },
  requirementRequestDigest = requirementSha(requirementCanonical(requirementRequest)),
  requirementOutput =
    JSON.stringify({
      version: 1,
      id: requirementOperation,
      taskId: 'requirement',
      requestDigest: requirementRequestDigest,
      threadId: requirementSession,
      turnId: 'installed-requirement-fixture',
      recordedAt: '2026-01-01T00:01:00Z',
      messages: [
        {
          id: 'installed-requirement-answer',
          phase: 'final_answer',
          text: requirementRaw,
          truncated: false,
        },
      ],
      fileChanges: [],
      diff: null,
      incomplete: false,
    }) + '\n';
assert.deepEqual(installedRequirementParser(requirementRaw), requirementProposal);
await mkdir(requirementDirectory, { recursive: true });
await writeFile(join(requirementDirectory, 'request.json'), JSON.stringify(requirementRequest));
await writeFile(join(requirementDirectory, 'continuation.md'), requirementContext.markdown);
await writeFile(join(requirementDirectory, 'output.json'), requirementOutput);
await writeFile(
  join(requirementDirectory, 'result.json'),
  JSON.stringify({
    version: 1,
    id: requirementOperation,
    taskId: 'requirement',
    requestDigest: requirementRequestDigest,
    state: 'completed',
    finishedAt: '2026-01-01T00:01:00Z',
    turn: 'installed-requirement-fixture',
    error: null,
    outputDigest: requirementSha(requirementOutput),
  }),
);
const requirementServer = await installedStartReview(requirementWorkspace, 'requirement', {
  allowTaskWrites: true,
});
try {
  const url = new URL(requirementServer.url),
    endpoint = url.origin + '/api/agreement/proposals',
    headers = {
      Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
      Origin: url.origin,
      'Content-Type': 'application/json',
    },
    post = (path, value) =>
      fetch(endpoint + path, { method: 'POST', headers, body: JSON.stringify(value) }),
    result = async (response, status = 200) => {
      const value = await response.json();
      assert.equal(response.status, status, JSON.stringify(value));
      return value;
    },
    source = { operation: requirementOperation },
    read = await result(await post('/read', source)),
    preview = await result(await post('/preview', { source }));
  assert.equal(read.current, 'current');
  assert.equal(read.origin.operation, requirementOperation);
  assert.equal(read.origin.requestDigest, requirementRequestDigest);
  assert.equal(read.rawReply, requirementRaw);
  assert.equal(preview.proposalDigest, read.proposalDigest);
  const saved = await result(await post('/save', preview.saveInput)),
    savedBytes = await readFile(requirementContractPath),
    savedContract = JSON.parse(savedBytes.toString('utf8'));
  assert.equal(saved.state, 'saved');
  assert.equal(saved.requestDigest, preview.requestDigest);
  assert.equal(saved.adoption.rawReply, requirementRaw);
  for (const field of ['mode', 'authority', 'sources', 'decisions'])
    assert.deepEqual(savedContract[field], requirementOriginal[field]);
  assert.equal(savedContract.intake.text, requirementOriginal.intake.text);
  assert.equal(savedContract.intake.state, 'reviewed');
  assert.equal(savedContract.title, requirementProposal.agreement.title);
  const repeated = await result(await post('/save', preview.saveInput));
  assert.equal(repeated.state, 'saved');
  assert.equal(repeated.requestDigest, preview.requestDigest);
  assert.deepEqual(await readFile(requirementContractPath), savedBytes);
  assert.deepEqual(await readdir(join(requirementWorkspace, 'clinx/tasks/requirement/revisions')), [
    preview.submission + '.json',
  ]);
  const reopened = await installedStartReview(requirementWorkspace, 'requirement');
  try {
    const freshUrl = new URL(reopened.url),
      freshEndpoint = freshUrl.origin + '/api/agreement/proposals',
      freshHeaders = {
        Authorization: 'Bearer ' + new URLSearchParams(freshUrl.hash.slice(1)).get('token'),
        Origin: freshUrl.origin,
        'Content-Type': 'application/json',
      },
      recovered = await result(
        await fetch(freshEndpoint + '/submissions/' + preview.submission, {
          headers: freshHeaders,
        }),
      );
    assert.equal(recovered.state, 'saved');
    assert.equal(recovered.requestDigest, preview.requestDigest);
    assert.equal(recovered.adoption.rawReply, requirementRaw);
    assert.equal(recovered.adoption.proposalDigest, read.proposalDigest);
    assert.equal(
      (
        await fetch(freshEndpoint + '/save', {
          method: 'POST',
          headers: freshHeaders,
          body: JSON.stringify(preview.saveInput),
        })
      ).status,
      403,
    );
  } finally {
    await reopened.stop();
  }
  await writeFile(join(requirementWorkspace, 'src/input.txt'), 'Changed after the retained source');
  const historical = await result(await post('/read', source));
  assert.equal(historical.current, 'changed');
  assert.equal(historical.rawReply, requirementRaw);
  assert.equal(historical.origin.operation, requirementOperation);
  assert.equal((await post('/preview', { source })).status, 409);
  assert.deepEqual(await readFile(requirementContractPath), savedBytes);
  assert.deepEqual(await readdir(join(requirementWorkspace, 'clinx/tasks/requirement/revisions')), [
    preview.submission + '.json',
  ]);
  assert.ok(!(await readdir(join(requirementWorkspace, '.clinx'))).includes('runs'));
  await assert.rejects(readFile(join(requirementWorkspace, 'unused.sock')), { code: 'ENOENT' });
} finally {
  await requirementServer.stop();
}
// Exercise the installed owner module and real HTTP reopening outside the
// source checkout. This does not launch a native host or execute project checks.
const interfaceServer = await installedStartReview(requirementWorkspace, 'requirement');
try {
  const current = new URL(interfaceServer.url);
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(current.hash.slice(1)).get('token'),
    Origin: current.origin,
    'Content-Type': 'application/json',
  };
  const requestId = randomUUID();
  const reopen = () =>
    fetch(current.origin + '/api/interface/reopen', {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: requestId }),
    }).then(async (response) => {
      assert.equal(response.status, 200);
      return response.json();
    });
  const one = await reopen(),
    again = await reopen();
  assert.deepEqual(again, one);
  assert.equal(one.taskId, 'requirement');
  const next = new URL(one.url);
  assert.notEqual(next.origin, current.origin);
  await interfaceServer.closeInterface();
  await interfaceServer.closed;
  assert.equal(interfaceServer.owner.state, 'running');
  const access = await fetch(next.origin + '/api/access', {
    headers: { Authorization: 'Bearer ' + new URLSearchParams(next.hash.slice(1)).get('token') },
  });
  assert.deepEqual(await access.json(), { connected: true });
  assert.equal((await fetch(next.origin + '/api/access', { headers })).status, 401);
  await interfaceServer.stop();
  await interfaceServer.owner.closed;
  await assert.rejects(fetch(next.origin + '/api/access'));
} finally {
  await interfaceServer.stop();
}
// Retain installed producer records after losing both task and configuration.
// Discovery must stay readable and never reconstruct a contract or authority.
const orphanWorkspace = join(temp, 'retained-history');
const retainedId = attachments.records[0].record.id;
await mkdir(join(orphanWorkspace, '.clinx/evidence/reading-list'), { recursive: true });
await cp(
  join(fullstack, '.clinx/evidence/reading-list', retainedId),
  join(orphanWorkspace, '.clinx/evidence/reading-list', retainedId),
  { recursive: true },
);
const retainedPath = '.clinx/evidence/reading-list/' + retainedId + '/record.json';
const retainedBytes = await readFile(join(orphanWorkspace, retainedPath));
const lostTasks = JSON.parse(run(binary, ['task', 'list', '--root', orphanWorkspace], temp));
assert.equal(lostTasks.tasks.length, 1);
assert.equal(lostTasks.tasks[0].id, 'reading-list');
assert.equal(lostTasks.tasks[0].title, null);
assert.equal(lostTasks.tasks[0].checkpoint, null);
assert.equal(lostTasks.tasks[0].recovery.state, 'missing-contract');
assert.ok(
  lostTasks.tasks[0].recovery.records.some(
    (record) => record.kind === 'observation' && record.path === retainedPath,
  ),
);
const retainedEvidence = JSON.parse(
  run(
    binary,
    ['evidence', 'list', 'reading-list', '--record', retainedId, '--root', orphanWorkspace],
    temp,
  ),
);
assert.equal(retainedEvidence.records[0].integrity, 'intact');
assert.notEqual(retainedEvidence.records[0].localBinding, 'matches');
const orphanServer = await installedStartReview(orphanWorkspace);
try {
  const url = new URL(orphanServer.url);
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
  };
  assert.equal((await fetch(url.origin + '/api/tasks')).status, 401);
  const listed = await (await fetch(url.origin + '/api/tasks', { headers })).json();
  assert.deepEqual(listed.tasks, lostTasks.tasks);
  const attention = await (
    await fetch(url.origin + '/api/tasks?q=reading-list&state=attention', { headers })
  ).json();
  assert.equal(attention.tasks[0].recovery.state, 'missing-contract');
  assert.match(await (await fetch(url.origin)).text(), /\/product-assets\/app\.js/);
  assert.match(await (await fetch(url.origin + '/legacy')).text(), /核对并恢复/);
} finally {
  await orphanServer.stop();
}
assert.deepEqual(await readFile(join(orphanWorkspace, retainedPath)), retainedBytes);
await assert.rejects(readFile(join(orphanWorkspace, 'clinx/tasks/reading-list/contract.json')), {
  code: 'ENOENT',
});
await assert.rejects(readFile(join(orphanWorkspace, 'clinx.config.json')), { code: 'ENOENT' });
assert.deepEqual(await readdir(join(orphanWorkspace, '.clinx')), ['evidence']);
// Complete the recovery using installed HTTP handlers, then inspect through the
// installed CLI outside the source checkout. Saving restores intent, not a run.
await writeFile(join(orphanWorkspace, 'input.txt'), 'Current reviewed input');
await writeFile(
  join(orphanWorkspace, 'clinx.config.json'),
  JSON.stringify({
    version: 1,
    name: 'recovered-workspace',
    sources: [{ id: 'current', path: '.', inputs: ['input.txt'] }],
    checks: [],
  }),
);
const recoveredServer = await installedStartReview(orphanWorkspace, undefined, {
  allowTaskWrites: true,
});
try {
  const url = new URL(recoveredServer.url);
  const headers = {
    Authorization: 'Bearer ' + new URLSearchParams(url.hash.slice(1)).get('token'),
    Origin: url.origin,
    'Content-Type': 'application/json',
  };
  const endpoint = url.origin + '/tasks/reading-list/api/recovery';
  const prepared = await (await fetch(endpoint, { headers })).json();
  assert.equal(prepared.state, 'missing');
  const input = {
    submission: randomUUID(),
    expectedHistoryDigest: prepared.historyDigest,
    expectedConfigDigest: prepared.workspace.configDigest,
    text: 'Continue the original reading-list requirement from its retained observations.',
    sources: ['current'],
    locale: 'en',
  };
  const save = () => fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(input) });
  const response = await save();
  assert.equal(response.status, 200);
  const contractPath = join(orphanWorkspace, 'clinx/tasks/reading-list/contract.json');
  const recovered = JSON.parse(await readFile(contractPath));
  assert.equal(recovered.mode, 'design');
  assert.equal(recovered.intake.state, 'needs-review');
  assert.deepEqual(recovered.authority, []);
  assert.equal(recovered.recovery.submission, input.submission);
  assert.equal((await (await save()).json()).alreadyRecorded, true);
  const listing = JSON.parse(run(binary, ['task', 'list', '--root', orphanWorkspace], temp));
  assert.equal(listing.tasks.length, 1);
  assert.equal(listing.tasks[0].id, 'reading-list');
  assert.equal(listing.tasks[0].checkpoint, null);
  assert.deepEqual(await readFile(join(orphanWorkspace, retainedPath)), retainedBytes);
  await unlink(contractPath);
  const unknown = await save();
  assert.equal(unknown.status, 400);
  assert.match((await unknown.json()).error, /unconfirmed outcome/);
  await assert.rejects(readFile(contractPath), { code: 'ENOENT' });
} finally {
  await recoveredServer.stop();
}
assert.equal(await digest(), beforeDigest, 'Candidate tarball changed during verification');
process.stdout.write(
  `PASS: isolated local/global-prefix installs, PATH command, help/text/JSON, example copying, static inspection, independent benchmark controls, packaged full-stack verification, attachment round-trip, raw cold-start preparation and Skill lifecycle (${pack.files.length} files).\nTested tarball: ${tarball}\nSHA-256: ${beforeDigest}\n`,
);
