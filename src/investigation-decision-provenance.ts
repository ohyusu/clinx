import { canonical } from './files.js';
import {
  assertInvestigationArchiveUnchanged,
  inspectInvestigationCitations,
  readInvestigationArchive,
} from './investigation-archive.js';
import { recordedInvestigationChoices } from './investigation-decision-values.js';
import { investigationPreviousSchema, type TaskContract } from './schema.js';
import {
  assertDecisionBasisCitations,
  type InvestigationDecisionBasis,
} from './investigation-decision-basis.js';
import type { Workspace } from './workspace.js';

/** Reuse only the exact saved answer to an identical original question and
 * complete decision definition. No strings are interpreted as a relationship. */
export async function investigationChoicesWithProvenance(
  workspace: Workspace,
  task: TaskContract,
  target: Awaited<ReturnType<typeof readInvestigationArchive>>,
  provenance?: { operation: string; reportDigest: string },
  proof?: { current: InvestigationDecisionBasis; historical: InvestigationDecisionBasis[] },
) {
  const direct = recordedInvestigationChoices(target, task);
  if (!provenance) return direct;
  investigationPreviousSchema.parse(provenance);
  if (direct.state !== 'none')
    throw new Error(
      'Decision provenance cannot replace or merge answers already bound to this report',
    );
  const original = await readInvestigationArchive(workspace.root, task.id, provenance.operation);
  if (
    original.reportDigest !== provenance.reportDigest ||
    canonical(original.input.selection) !== canonical(target.input.selection) ||
    canonical(original.input.questions) !== canonical(target.input.questions)
  )
    throw new Error('Decision provenance does not refer to the exact original question selection');
  const decisions = (archive: typeof original) =>
    archive.report.findings
      .filter((finding) => finding.classification === 'decision')
      .sort((a, b) => a.questionIndex - b.questionIndex);
  if (!decisions(target).length || canonical(decisions(original)) !== canonical(decisions(target)))
    throw new Error(
      'Decision provenance requires identical complete business question definitions',
    );
  const saved = recordedInvestigationChoices(original, task);
  if (saved.state !== 'recorded')
    throw new Error('Decision provenance has no complete exact saved answers');
  if (proof)
    await assertDecisionBasisCitations(workspace.root, proof.current, original, proof.historical);
  else if (
    (await inspectInvestigationCitations(workspace, task, original.report)).some(
      (citation) =>
        decisions(original).some((finding) => finding.questionIndex === citation.questionIndex) &&
        citation.state !== 'current',
    )
  )
    throw new Error('Decision provenance citations changed or are unavailable');
  await assertInvestigationArchiveUnchanged(workspace.root, task.id, original);
  await assertInvestigationArchiveUnchanged(workspace.root, task.id, target);
  return saved;
}
