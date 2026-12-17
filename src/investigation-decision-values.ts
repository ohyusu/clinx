import { canonical } from './files.js';
import {
  investigationChoiceSchema,
  type InvestigationChoice,
  type InvestigationReport,
  type TaskContract,
} from './schema.js';

// Pure declaration identity and validation. Saving, archive inspection and
// scheduling depend on these rules; these rules cannot depend on those layers.
type Choice = InvestigationChoice;
type RecordedInvestigationContext = {
  operation: string;
  reportDigest: string;
  report: InvestigationReport;
  input: { questions: string[] };
};
type Decision = Extract<InvestigationReport['findings'][number], { classification: 'decision' }>;

export const choiceBasis = (report: RecordedInvestigationContext, choice: Choice) =>
  canonical({
    kind: 'clinx-investigation-decision',
    version: 1,
    operation: report.operation,
    reportDigest: report.reportDigest,
    questionIndex: choice.questionIndex,
    ...('option' in choice ? { option: choice.option } : { value: choice.value }),
  });

export function choiceLabel(finding: Decision, choice: Choice): string {
  if ('input' in finding) {
    if (!('value' in choice))
      throw new Error('This business question requires an explicit value, not an option');
    const input = finding.input,
      value = choice.value;
    if (input.kind === 'text') {
      if (typeof value !== 'string' || !value.trim() || value.length > 1024)
        throw new Error('This business value must be nonblank text of at most 1024 characters');
      return value;
    }
    if (typeof value !== 'number' || !Number.isFinite(value))
      throw new Error('This business value must be a finite number');
    if (input.integer === true && !Number.isInteger(value))
      throw new Error('This business value must be an integer');
    if (input.minimum !== undefined && value < input.minimum)
      throw new Error('This business value is below the declared minimum');
    if (input.maximum !== undefined && value > input.maximum)
      throw new Error('This business value exceeds the declared maximum');
    return String(value) + (input.unit === undefined ? '' : ' ' + input.unit);
  }
  if (!('option' in choice))
    throw new Error('This business question requires one of its declared options');
  const option = finding.options.find((item) => item.id === choice.option);
  if (!option) throw new Error('A selected option does not belong to this business decision');
  return option.label;
}

function recordedScalarChoices(
  report: RecordedInvestigationContext,
  finding: Decision,
  task: TaskContract,
) {
  const matches = new Map<string, Choice>();
  let conflict = false;
  for (const entry of task.decisions) {
    let basis: unknown;
    try {
      basis = JSON.parse(entry.basis);
    } catch {
      continue;
    }
    if (!basis || typeof basis !== 'object' || Array.isArray(basis)) continue;
    const candidate = basis as Record<string, unknown>;
    if (
      candidate.kind !== 'clinx-investigation-decision' ||
      candidate.version !== 1 ||
      candidate.operation !== report.operation ||
      candidate.reportDigest !== report.reportDigest ||
      candidate.questionIndex !== finding.questionIndex
    )
      continue;
    const parsed = investigationChoiceSchema.safeParse({
      questionIndex: candidate.questionIndex,
      value: candidate.value,
    });
    if (!parsed.success || choiceBasis(report, parsed.data) !== entry.basis) {
      conflict = true;
      continue;
    }
    try {
      if (
        entry.question !== report.input.questions[finding.questionIndex] ||
        entry.choice !== choiceLabel(finding, parsed.data)
      )
        throw new Error('Recorded value does not match its source question');
      matches.set(canonical(parsed.data), parsed.data);
    } catch {
      conflict = true;
    }
  }
  return { choices: [...matches.values()], conflict };
}

/** Inspect only exact local decision declarations, without reading source files or
 * claiming that their investigation basis is current or accepted. */
export function recordedInvestigationChoices(
  report: RecordedInvestigationContext,
  task: TaskContract,
) {
  const findings = report.report.findings.filter(
    (finding) => finding.classification === 'decision',
  );
  const choices: Choice[] = [];
  let conflict = false;
  for (const finding of findings) {
    if ('input' in finding) {
      const saved = recordedScalarChoices(report, finding, task);
      conflict ||= saved.conflict || saved.choices.length > 1;
      if (saved.choices.length === 1) choices.push(saved.choices[0]!);
      continue;
    }
    const matches = finding.options.flatMap((option) => {
      const choice = { questionIndex: finding.questionIndex, option: option.id };
      const basis = choiceBasis(report, choice);
      const entries = task.decisions.filter((record) => record.basis === basis);
      if (
        entries.some(
          (record) =>
            record.question !== report.input.questions[finding.questionIndex] ||
            record.choice !== option.label,
        )
      )
        conflict = true;
      return entries.length ? [choice] : [];
    });
    if (matches.length > 1) conflict = true;
    else if (matches[0]) choices.push(matches[0]);
  }
  return {
    state: conflict
      ? ('conflict' as const)
      : choices.length === findings.length && findings.length > 0
        ? ('recorded' as const)
        : choices.length
          ? ('partial' as const)
          : ('none' as const),
    choices: choices.sort((a, b) => a.questionIndex - b.questionIndex),
  };
}
