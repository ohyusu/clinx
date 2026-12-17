import { canonical } from './files.js';
import type { InvestigationCitationState } from './investigation-archive.js';
import type {
  InvestigationFollowUp,
  InvestigationPrevious,
  InvestigationReport,
  InvestigationSelection,
  TaskHandoff,
} from './schema.js';

type Finding = InvestigationReport['findings'][number];
type Previous = NonNullable<NonNullable<TaskHandoff['snapshot']>['previousInvestigation']>;

function wording(finding: Finding) {
  const { questionIndex, classification, citations, ...record } = finding;
  void questionIndex;
  void classification;
  void citations;
  return canonical(record);
}

function comparison(current: Finding, previous: Finding) {
  const currentDeclarations = new Set(current.citations.map((citation) => canonical(citation))),
    previousDeclarations = new Set(previous.citations.map((citation) => canonical(citation)));
  return {
    previousClassification: previous.classification,
    classificationChanged: current.classification !== previous.classification,
    wordingChanged: wording(current) !== wording(previous),
    citations: {
      added: current.citations.filter((citation) => !previousDeclarations.has(canonical(citation))),
      removed: previous.citations.filter(
        (citation) => !currentDeclarations.has(canonical(citation)),
      ),
      retained: current.citations.filter((citation) =>
        previousDeclarations.has(canonical(citation)),
      ),
    },
  };
}

/** Derive a bounded, read-only view from already inspected records. An exact
 * citation declaration or changed classification is a record difference, never
 * evidence of progress, resolution, applicability, or acceptance. */
export function buildInvestigationFollowUp(options: {
  report: InvestigationReport;
  reportDigest: string;
  input: InvestigationSelection;
  citations: InvestigationCitationState[];
  previousReference?: InvestigationPrevious;
  previous?: Previous;
  previousIssue?: string;
}): InvestigationFollowUp {
  const { report, reportDigest, input, citations, previousReference } = options;
  let previous = options.previous,
    previousStatus: InvestigationFollowUp['previous'] = { status: 'none' };
  if (previousReference) {
    let issue = options.previousIssue;
    if (
      previous &&
      (previous.operation !== previousReference.operation ||
        previous.reportDigest !== previousReference.reportDigest ||
        canonical(previous.selection) !== canonical(previousReference) ||
        canonical(previous.input) !== canonical(input) ||
        previous.report.taskId !== report.taskId)
    ) {
      issue ||= 'The previous investigation does not match the exact selected report and input';
      previous = undefined;
    }
    if (issue || !previous) {
      previousStatus = {
        status: 'unavailable',
        reference: previousReference,
        issue: issue || 'The selected previous investigation could not be checked',
      };
      previous = undefined;
    } else {
      previousStatus = { status: 'available', reference: previousReference };
    }
  } else {
    // A supplied archive without an explicit request is not an implicit latest.
    previous = undefined;
  }
  return {
    previous: previousStatus,
    questions: report.findings.map((finding) => {
      const states = { current: 0, changed: 0, unavailable: 0 };
      for (const citation of finding.citations) {
        const state = citations.find(
          (item) =>
            item.questionIndex === finding.questionIndex &&
            canonical(item.citation) === canonical(citation),
        );
        states[state?.state ?? 'unavailable']++;
      }
      const next =
          states.changed || states.unavailable
            ? 'recheck-evidence'
            : finding.classification === 'follow-up'
              ? 'investigate'
              : finding.classification === 'fact'
                ? 'review-finding'
                : finding.classification,
        earlier = previous?.report.findings.find(
          (item) => item.questionIndex === finding.questionIndex,
        );
      return {
        identity: { reportDigest, questionIndex: finding.questionIndex },
        classification: finding.classification,
        next,
        citations: states,
        comparison: earlier ? comparison(finding, earlier) : null,
      };
    }),
  };
}
