import { readdir, readFile, access } from 'node:fs/promises';
import { join, dirname, resolve, relative } from 'node:path';
import { assertPublicFile } from './release-scan.mjs';
import { checkTranslations } from './translations.mjs';
import { syncSkills } from './sync-skills.mjs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  testComparisonSelectionSchema,
  junitDiagnosticsSchema,
  configSchema,
  taskSchema,
  receiptSchema,
  checkpointSchema,
  checkpointInputSchema,
  evidenceSchema,
  evidenceInputSchema,
  feedbackInputSchema,
  resultFeedbackInputSchema,
  feedbackRepairInputSchema,
  feedbackRepairRequestSchema,
  codeReviewSaveSchema,
  codeReviewSelectionSchema,
  workingChangeSelectionSchema,
  workVerificationSelectionSchema,
  feedbackUpdateInputSchema,
  feedbackEventSchema,
  metricEventInputSchema,
  metricEventSchema,
  activityConfigurationSchema,
  activityCaptureSchema,
  activityFactSchema,
  hostTurnPreviewInputSchema,
  reviewInterfaceReopenInputSchema,
  reviewInterfaceReopenResultSchema,
  hostTurnInputSchema,
  requirementInquiryInputSchema,
  requirementInquiryRequestSchema,
  requirementInquiryHandoffSchema,
  hostTurnReplySchema,
  nativeGoalReplySchema,
  hostTurnRequestSchema,
  hostTurnResultSchema,
  hostTurnOutputSchema,
  investigationReadPlanSchema,
  investigationReadRequestInputSchema,
  investigationReadRequestSchema,
  investigationReadReceiptSchema,
  investigationDelegationInputSchema,
  hostTurnAckSchema,
  hostSessionsInputSchema,
  hostSessionCreateInputSchema,
  hostSessionCreateRequestSchema,
  hostSessionCreateResultSchema,
  hostContinuationInputSchema,
  hostContinuationRequestSchema,
  hostContinuationResultSchema,
  reviewExecutionInputSchema,
  reviewExecutionRequestSchema,
  reviewExecutionResultSchema,
  reviewCheckInputSchema,
  reviewCheckSaveSchema,
  reviewAttachmentInputSchema,
  reviewAttachmentSaveSchema,
  workItemSelectionSchema,
  workItemProposalSchema,
  workItemAdoptionReferenceSchema,
  workItemProposalAdoptionSchema,
  workItemProposalSourceSchema,
  workItemProposalPreviewSchema,
  workItemProposalSaveSchema,
  reviewWorkItemsInputSchema,
  reviewWorkItemsSaveSchema,
  workItemProgressInputSchema,
  workItemProgressRecordSchema,
  scenarioReviewInputSchema,
  scenarioReviewRecordSchema,
  reviewScenarioInputSchema,
  reviewScenarioSaveSchema,
  reviewPlanInputSchema,
  reviewPlanSaveSchema,
  sourceRegistrationInputSchema,
  sourceRegistrationSaveSchema,
  workspaceDefinitionSchema,
  workspaceDefinitionInputSchema,
  workspaceDefinitionApplySchema,
  teamWorkspaceSchema,
  teamMemberInputSchema,
  teamMemberViewSchema,
  teamRequirementCreateSchema,
  teamRequirementRevisionSchema,
  teamRequirementViewSchema,
  teamWorkQuerySchema,
  teamWorkPageSchema,
  teamCandidateSaveSchema,
  teamCandidateReferenceSchema,
  teamDecisionSaveSchema,
  teamFeedbackSaveSchema,
  teamEventSchema,
  teamMutationReceiptSchema,
  teamShareInputSchema,
  teamShareRequestSchema,
  teamShareAttemptSchema,
  teamUpdatesSelectionSchema,
  workspaceSetupInputSchema,
  workspaceInputsInputSchema,
  workspaceSetupSaveSchema,
} from '../dist/schema.js';
import { z } from 'zod';

const root = fileURLToPath(new URL('../', import.meta.url));
const omit = new Set([
  'node_modules',
  '.git',
  '.clinx',
  'dist',
  'artifacts',
  'target',
  'coverage',
  '.DS_Store',
]);
let count = 0;
const walk = async (dir) => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (omit.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(path);
      continue;
    }
    const content = await assertPublicFile(path, relative(root, path));
    count++;
    if (!path.endsWith('.md')) continue;
    const markdownPath = relative(root, path);
    let inFence = false;
    let previousHeading = 0;
    let h1Count = 0;
    for (const [index, line] of content.split('\n').entries()) {
      if (/^```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const heading = /^(#{1,6})\s+/.exec(line);
      if (!heading) continue;
      const level = heading[1].length;
      if (level === 1) h1Count++;
      assert.ok(
        previousHeading === 0 || level <= previousHeading + 1,
        `${markdownPath}:${index + 1}: heading level skips from ${previousHeading} to ${level}`,
      );
      previousHeading = level;
    }
    assert.ok(!inFence, `${markdownPath}: unclosed fenced code block`);
    assert.equal(h1Count, 1, `${markdownPath}: expected exactly one level-one heading`);
    if (
      /(^|\/)(?:README|CONTRIBUTING|SECURITY|CHANGELOG)\.zh-CN\.md$/.test(markdownPath) ||
      markdownPath.startsWith('docs/zh-CN/')
    ) {
      assert.doesNotMatch(
        content,
        /\*\*[^*\n]+：\*\*/,
        `${markdownPath}: keep the Chinese colon outside bold text`,
      );
    }
    for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
      const link = match[1].split('#')[0];
      if (!link || /^[a-z]+:/i.test(link)) continue;
      await access(resolve(dirname(path), link));
    }
  }
};
await walk(root);
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
assert.equal(manifest.name, 'clinx');
assert.equal(manifest.bin.clinx, 'bin/clinx.mjs');
const lock = JSON.parse(await readFile(join(root, 'npm-shrinkwrap.json'), 'utf8'));
assert.equal(lock.name, manifest.name);
assert.equal(lock.version, manifest.version);
assert.equal(lock.packages[''].version, manifest.version);
assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
// npm consumers can re-resolve transitive ranges even with a packaged shrinkwrap.
// Keep this small runtime closure flat and exact, and verify actual installations.
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path || entry.dev) continue;
  assert.match(path, /^node_modules\/(?:@[^/]+\/)?[^/]+$/, 'Review nested runtime dependencies');
  assert.equal(
    manifest.dependencies[path.slice('node_modules/'.length)],
    entry.version,
    `Pin the complete runtime closure: ${path}`,
  );
}
assert.ok(
  !(await readdir(root)).includes('package-lock.json'),
  'Keep one publishable dependency lock',
);
for (const path of ['.github/workflows/ci.yml', 'evals/benchmark/workflow/agent-benchmark.yml']) {
  const workflow = await readFile(join(root, path), 'utf8');
  const actions = [...workflow.matchAll(/\buses:\s+([^\s]+)/g)].map((match) => match[1]);
  assert.ok(actions.length > 0, `Expected pinned Actions in ${path}`);
  for (const action of actions)
    assert.match(action, /^[^@\s]+@[a-f0-9]{40}$/, `Pin Actions to a full commit in ${path}`);
  assert.equal(
    (workflow.match(/uses:\s+actions\/checkout@/g) ?? []).length,
    (workflow.match(/persist-credentials:\s+false/g) ?? []).length,
    `Every checkout must disable persisted credentials in ${path}`,
  );
}
const translatedPairs = await checkTranslations(root);
const runtimeModules = (await readdir(join(root, 'src'))).filter((name) => name.endsWith('.ts'));
for (const name of runtimeModules)
  for (const extension of ['.js', '.js.map'])
    assert.ok(
      manifest.files.includes(`dist/${name.slice(0, -3)}${extension}`),
      `Runtime artifact missing from package: ${name.slice(0, -3)}${extension}`,
    );
// Runtime modules should have one-way ownership. Checking emitted JavaScript avoids
// rejecting type-only relationships that TypeScript removes from the actual module graph.
const runtimeGraph = new Map();
for (const source of runtimeModules) {
  const module = source.slice(0, -3) + '.js';
  const content = await readFile(join(root, 'dist', module), 'utf8');
  runtimeGraph.set(
    module,
    [...content.matchAll(/(?:\bfrom\s+|^\s*import\s*)['"](\.\/[^'"]+\.js)['"]/gm)]
      .map((match) => match[1].slice(2))
      .filter((dependency) => runtimeModules.includes(dependency.replace(/\.js$/, '.ts'))),
  );
}
const visiting = new Set();
const visited = new Set();
const moduleStack = [];
function assertAcyclic(module) {
  if (visited.has(module)) return;
  if (visiting.has(module)) {
    const start = moduleStack.indexOf(module);
    assert.fail(`Runtime import cycle: ${[...moduleStack.slice(start), module].join(' -> ')}`);
  }
  visiting.add(module);
  moduleStack.push(module);
  for (const dependency of runtimeGraph.get(module) ?? []) assertAcyclic(dependency);
  moduleStack.pop();
  visiting.delete(module);
  visited.add(module);
}
for (const module of runtimeGraph.keys()) assertAcyclic(module);
for (const [name, schema] of Object.entries({
  'test-comparison-selection': testComparisonSelectionSchema,
  'junit-diagnostics': junitDiagnosticsSchema,
  config: configSchema,
  task: taskSchema,
  receipt: receiptSchema,
  checkpoint: checkpointSchema,
  'checkpoint-input': checkpointInputSchema,
  evidence: evidenceSchema,
  'evidence-input': evidenceInputSchema,
  'feedback-input': feedbackInputSchema,
  'result-feedback-input': resultFeedbackInputSchema,
  'feedback-repair-input': feedbackRepairInputSchema,
  'feedback-repair-request': feedbackRepairRequestSchema,
  'code-review-save': codeReviewSaveSchema,
  'code-review-selection': codeReviewSelectionSchema,
  'working-change-selection': workingChangeSelectionSchema,
  'work-verification-selection': workVerificationSelectionSchema,
  'feedback-update-input': feedbackUpdateInputSchema,
  'feedback-event': feedbackEventSchema,
  'metric-event-input': metricEventInputSchema,
  'metric-event': metricEventSchema,
  'activity-configuration': activityConfigurationSchema,
  'activity-capture': activityCaptureSchema,
  'activity-fact': activityFactSchema,
  'host-turn-preview-input': hostTurnPreviewInputSchema,
  'host-turn-input': hostTurnInputSchema,
  'requirement-inquiry-input': requirementInquiryInputSchema,
  'requirement-inquiry-request': requirementInquiryRequestSchema,
  'requirement-inquiry-handoff': requirementInquiryHandoffSchema,
  'host-turn-reply': hostTurnReplySchema,
  'native-goal-reply': nativeGoalReplySchema,
  'host-turn-request': hostTurnRequestSchema,
  'host-turn-result': hostTurnResultSchema,
  'host-turn-output': hostTurnOutputSchema,
  'investigation-read-plan': investigationReadPlanSchema,
  'investigation-read-request-input': investigationReadRequestInputSchema,
  'investigation-read-request': investigationReadRequestSchema,
  'investigation-read-receipt': investigationReadReceiptSchema,
  'investigation-delegation-input': investigationDelegationInputSchema,
  'host-turn-ack': hostTurnAckSchema,
  'host-sessions-input': hostSessionsInputSchema,
  'host-session-create-input': hostSessionCreateInputSchema,
  'host-session-create-request': hostSessionCreateRequestSchema,
  'host-session-create-result': hostSessionCreateResultSchema,
  'host-continuation-input': hostContinuationInputSchema,
  'host-continuation-request': hostContinuationRequestSchema,
  'host-continuation-result': hostContinuationResultSchema,
  'review-execution-input': reviewExecutionInputSchema,
  'review-interface-reopen-input': reviewInterfaceReopenInputSchema,
  'review-interface-reopen-result': reviewInterfaceReopenResultSchema,
  'review-execution-request': reviewExecutionRequestSchema,
  'review-execution-result': reviewExecutionResultSchema,
  'review-check-input': reviewCheckInputSchema,
  'review-check-save': reviewCheckSaveSchema,
  'review-attachment-input': reviewAttachmentInputSchema,
  'review-attachment-save': reviewAttachmentSaveSchema,
  'work-item-selection': workItemSelectionSchema,
  'work-item-proposal': workItemProposalSchema,
  'work-item-adoption-reference': workItemAdoptionReferenceSchema,
  'work-item-proposal-adoption': workItemProposalAdoptionSchema,
  'work-item-proposal-source': workItemProposalSourceSchema,
  'work-item-proposal-preview': workItemProposalPreviewSchema,
  'work-item-proposal-save': workItemProposalSaveSchema,
  'review-work-items-input': reviewWorkItemsInputSchema,
  'review-work-items-save': reviewWorkItemsSaveSchema,
  'work-item-progress-input': workItemProgressInputSchema,
  'work-item-progress-record': workItemProgressRecordSchema,
  'scenario-review-input': scenarioReviewInputSchema,
  'scenario-review-record': scenarioReviewRecordSchema,
  'review-scenario-input': reviewScenarioInputSchema,
  'review-scenario-save': reviewScenarioSaveSchema,
  'review-plan-input': reviewPlanInputSchema,
  'review-plan-save': reviewPlanSaveSchema,
  'source-registration-input': sourceRegistrationInputSchema,
  'source-registration-save': sourceRegistrationSaveSchema,
  'workspace-definition': workspaceDefinitionSchema,
  'workspace-definition-input': workspaceDefinitionInputSchema,
  'workspace-definition-apply': workspaceDefinitionApplySchema,
  'team-workspace': teamWorkspaceSchema,
  'team-member-input': teamMemberInputSchema,
  'team-member-view': teamMemberViewSchema,
  'team-requirement-create': teamRequirementCreateSchema,
  'team-requirement-revision': teamRequirementRevisionSchema,
  'team-requirement-view': teamRequirementViewSchema,
  'team-work-query': teamWorkQuerySchema,
  'team-work-page': teamWorkPageSchema,
  'team-candidate-save': teamCandidateSaveSchema,
  'team-candidate-reference': teamCandidateReferenceSchema,
  'team-decision-save': teamDecisionSaveSchema,
  'team-feedback-save': teamFeedbackSaveSchema,
  'team-event': teamEventSchema,
  'team-mutation-receipt': teamMutationReceiptSchema,
  'team-share-input': teamShareInputSchema,
  'team-share-request': teamShareRequestSchema,
  'team-share-attempt': teamShareAttemptSchema,
  'team-updates-selection': teamUpdatesSelectionSchema,
  'workspace-setup-input': workspaceSetupInputSchema,
  'workspace-inputs-input': workspaceInputsInputSchema,
  'workspace-setup-save': workspaceSetupSaveSchema,
})) {
  const actual = JSON.parse(await readFile(join(root, 'schemas', `${name}.schema.json`), 'utf8'));
  assert.deepEqual(actual, z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' }));
}
await syncSkills(root);
for (const name of ['clinx-delivery', 'clinx-knowledge']) {
  const skill = await readFile(join(root, `skills/${name}/SKILL.md`), 'utf8');
  assert.ok(skill.startsWith(`---\nname: ${name}\ndescription: `));
  assert.match(skill, /\nlicense: MIT\n/);
  assert.equal(
    await readFile(join(root, `skills/${name}/LICENSE`), 'utf8'),
    await readFile(join(root, 'LICENSE'), 'utf8'),
  );
  assert.ok(skill.split('\n').length < 160, 'Keep Skill entry concise');
  const metadata = await readFile(join(root, `skills/${name}/agents/openai.yaml`), 'utf8');
  assert.ok(metadata.includes('$' + name));
}
const text = z.string().trim().min(1);
const scenario = z
  .object({
    id: text.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    request: text,
    prepare: text.optional(),
    fixture: text.optional(),
    evaluatorSetup: text.optional(),
    evaluate: z.array(text).min(1),
  })
  .strict()
  .refine((s) => Boolean(s.prepare) !== Boolean(s.fixture), 'Choose preparation or fixture');
const scenarios = z
  .object({
    version: z.literal(1),
    status: z.literal('protocol-not-a-measured-agent-benchmark'),
    scenarios: z.array(scenario).min(1),
  })
  .strict()
  .parse(JSON.parse(await readFile(join(root, 'evals/scenarios.json'), 'utf8')));
assert.equal(new Set(scenarios.scenarios.map((s) => s.id)).size, scenarios.scenarios.length);
for (const scenario of scenarios.scenarios) {
  if (scenario.fixture) await access(resolve(root, scenario.fixture));
  if (scenario.prepare)
    assert.match(
      scenario.prepare,
      /^node evals\/prepare\.mjs (greenfield|brownfield|cold-start|bulk-reset)$/,
    );
}
process.stdout.write(
  `PASS: ${count} authored/generated source files checked; local Markdown links, ${translatedPairs} translation byte bindings, schema sync, Skill metadata and basic private-material heuristics.\n`,
);
