import { boundedPath, canonical, readJson, sha256 } from './files.js';
import { readInvestigation } from './investigations.js';
import {
  choiceBasis,
  choiceLabel,
  recordedInvestigationChoices,
} from './investigation-decision-values.js';
export { recordedInvestigationChoices } from './investigation-decision-values.js';
import { investigationDecisionInputSchema, parseTask, type InvestigationChoice } from './schema.js';
import { reviseTask, taskPath } from './task.js';
import { openWorkspace } from './workspace.js';
import {
  decisionOnlyContractRevision,
  investigationDecisionImpact,
} from './investigation-decision-impact.js';

import {
  workDecisionId,
  findWorkDecisionIntent,
  readWorkDecisionIntent,
  type WorkDecisionTarget,
} from './work-decision-intent.js';

type Investigation = Awaited<ReturnType<typeof readInvestigation>>;
type Choice = InvestigationChoice;
function nextAfterDecision(taskId: string, report: Investigation) {
  const path = `/tasks/${taskId}/work`;
  return report.input.proposal.kind === 'clinx-requirement-proposal'
    ? path +
        '#purpose=requirement&focus=contract&requirementInvestigation=' +
        encodeURIComponent(
          JSON.stringify({ operation: report.operation, reportDigest: report.reportDigest }),
        )
    : path;
}

async function definition(root: string, taskId: string) {
  const workspace = await openWorkspace(root);
  const original = await readJson(
    await boundedPath(workspace.root, `${taskPath(taskId)}/contract.json`),
  );
  const task = parseTask(original);
  if (task.id !== taskId) throw new Error('Task ID does not match its directory');
  return {
    workspace,
    task,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
  };
}

function decisionSource(operation: string, reportDigest: string) {
  return { kind: 'investigation' as const, operation, reportDigest };
}
async function retainedIntent(
  root: string,
  taskId: string,
  operation: string,
  reportDigest: string,
  options: { decisionId?: string; revision?: string; payloadDigest?: string } = {},
) {
  try {
    const decisionIntent = options.revision
      ? await readWorkDecisionIntent(root, taskId, options.revision)
      : await findWorkDecisionIntent(root, taskId, {
          source: decisionSource(operation, reportDigest),
          ...(options.decisionId ? { decisionId: options.decisionId } : {}),
          ...(options.payloadDigest ? { payloadDigest: options.payloadDigest } : {}),
        });
    if (
      decisionIntent &&
      (canonical(decisionIntent.intent.source) !==
        canonical(decisionSource(operation, reportDigest)) ||
        (options.decisionId && options.decisionId !== decisionIntent.intent.decisionId) ||
        (options.payloadDigest && options.payloadDigest !== decisionIntent.intent.payloadDigest))
    )
      throw new Error('Wrong decision identity');
    return { decisionIntent, decisionIntentIssue: null };
  } catch {
    return {
      decisionIntent: null,
      decisionIntentIssue:
        'The exact committed decision intent is unavailable. Inspect the original revision; no continuation is replayed.',
    };
  }
}
async function recordedIntent(
  root: string,
  taskId: string,
  report: Investigation,
  task: ReturnType<typeof parseTask>,
) {
  const prior = recordedInvestigationChoices(report, task);
  if (prior.state !== 'recorded') return { decisionIntent: null, decisionIntentIssue: null };
  const entries = [...prior.choices]
    .sort((a, b) => a.questionIndex - b.questionIndex)
    .map((choice) => {
      const finding = report.report.findings
        .filter((item) => item.classification === 'decision')
        .find((item) => item.questionIndex === choice.questionIndex)!;
      return {
        question: report.input.questions[choice.questionIndex]!,
        choice: choiceLabel(finding, choice),
        basis: choiceBasis(report, choice),
      };
    });
  return retainedIntent(root, taskId, report.operation, report.reportDigest, {
    payloadDigest: sha256(canonical(entries)),
  });
}

/** Read explicit choices separately from the AI's recommendation or source facts.
 * These are local task declarations, never authenticated organizational approval. */
export async function reviewInvestigation(root: string, taskId: string, operation: string) {
  const report = await readInvestigation(root, taskId, operation);
  let state: Awaited<ReturnType<typeof definition>>;
  try {
    state = await definition(root, taskId);
  } catch (error) {
    return {
      ...report,
      current: 'unavailable' as const,
      issue: String(error).slice(0, 2048),
      taskTitle: taskId,
      recordedDecisions: { state: 'unavailable' as const, choices: [] as Choice[] },
      decisionIntent: null,
      decisionIntentIssue: null,
    };
  }
  if (report.configDigest === null || report.contractDigest === null) {
    const prior = recordedInvestigationChoices(report, state.task);
    return {
      ...report,
      taskTitle: state.task.title,
      ...(await recordedIntent(root, taskId, report, state.task)),
      recordedDecisions:
        prior.state === 'recorded'
          ? prior
          : { state: 'unavailable' as const, choices: prior.choices },
    };
  }
  if (report.contractDigest !== state.contractDigest || report.configDigest !== state.configDigest)
    throw new Error('Task declarations changed during investigation reading; read again');
  return {
    ...report,
    taskTitle: state.task.title,
    ...(await recordedIntent(root, taskId, report, state.task)),
    recordedDecisions: recordedInvestigationChoices(report, state.task),
  };
}

/** Only explicit business answers are saved. Facts, access requests, conflicts,
 * work items, mode, native permissions and acceptance are never promoted here. */
export async function saveInvestigationDecisions(
  root: string,
  taskId: string,
  operation: string,
  value: unknown,
  target: WorkDecisionTarget = { kind: 'manual' },
) {
  const input = investigationDecisionInputSchema.parse(value);
  const report = await readInvestigation(root, taskId, operation);
  if (report.reportDigest !== input.expectedReportDigest)
    throw new Error('The original investigation changed; read its result before choosing');
  const wanted = [...input.choices].sort((a, b) => a.questionIndex - b.questionIndex);
  const findings = report.report.findings.filter(
    (finding) => finding.classification === 'decision',
  );
  if (
    !findings.length ||
    findings.length !== wanted.length ||
    findings.some(
      (finding) => !wanted.some((choice) => choice.questionIndex === finding.questionIndex),
    )
  )
    throw new Error(
      'Provide one explicit answer for every business decision in this investigation',
    );
  const entries = wanted.map((choice) => {
    const finding = findings.find((item) => item.questionIndex === choice.questionIndex)!;
    return {
      question: report.input.questions[choice.questionIndex]!,
      choice: choiceLabel(finding, choice),
      basis: choiceBasis(report, choice),
    };
  });
  const source = decisionSource(operation, report.reportDigest);
  const decisionId = workDecisionId(taskId, source, input);
  const payloadDigest = sha256(canonical(entries));
  const state = await definition(root, taskId);
  const prior = recordedInvestigationChoices(report, state.task);
  if (prior.state === 'recorded' && canonical(prior.choices) === canonical(wanted)) {
    const decisionImpact = await investigationDecisionImpact(
      root,
      taskId,
      {
        operation,
        reportDigest: report.reportDigest,
      },
      wanted,
    );
    return {
      saved: true as const,
      ...(await retainedIntent(root, taskId, operation, report.reportDigest, {
        decisionId,
        payloadDigest,
      })),
      alreadyRecorded: true,
      taskId,
      next: nextAfterDecision(taskId, report),
      decisions: wanted,
      acceptance: 'not-performed' as const,
      decisionImpact,
    };
  }
  if (prior.state !== 'none')
    throw new Error(
      'Recorded decisions differ or are incomplete; inspect the saved task before changing them',
    );
  if (report.current !== 'current')
    throw new Error(
      'The investigation basis is no longer current; investigate the changed context first',
    );
  if (report.contractDigest !== state.contractDigest || report.configDigest !== state.configDigest)
    throw new Error('Task declarations changed during decision inspection; read again');
  if (
    report.citations.some(
      (citation) =>
        wanted.some((choice) => choice.questionIndex === citation.questionIndex) &&
        citation.state !== 'current',
    )
  )
    throw new Error('A source for this business decision is unavailable or changed; read it first');
  if (
    input.expectedConfigDigest !== state.configDigest ||
    input.expectedContractDigest !== state.contractDigest
  )
    throw new Error('Task declarations changed since this result was displayed; read again');
  const committed = await reviseTask(
    state.workspace,
    taskId,
    { ...state.task, decisions: [...state.task.decisions, ...entries] },
    `Record explicit business choices from investigation ${operation}; report ${report.reportDigest}. This records choices, not acceptance or extra authority.`,
    {
      expectedConfigDigest: input.expectedConfigDigest,
      expectedContractDigest: input.expectedContractDigest,
      businessDecision: {
        source,
        decisionId,
        entries,
        target,
        basisDigest:
          target.kind === 'manual'
            ? sha256(
                canonical({
                  source,
                  configDigest: state.configDigest,
                  contractDigest: state.contractDigest,
                }),
              )
            : target.basisDigest,
      },
      preCommitGuard: async () => {
        const checked = await readInvestigation(root, taskId, operation);
        if (
          checked.reportDigest !== input.expectedReportDigest ||
          checked.current !== 'current' ||
          checked.contractDigest !== input.expectedContractDigest ||
          checked.configDigest !== input.expectedConfigDigest ||
          checked.citations.some(
            (citation) =>
              wanted.some((choice) => choice.questionIndex === citation.questionIndex) &&
              citation.state !== 'current',
          )
        )
          throw new Error('Investigation or decision sources changed before saving; read again');
      },
    },
  );
  // The persisted plans are the only source of dependency truth available at
  // this point. Return their exact affected branches so a coordinator can
  // rebind the changed task and continue only those branches; this function
  // deliberately does not start or replay native work itself.
  const decisionImpact = await investigationDecisionImpact(
    root,
    taskId,
    {
      operation,
      reportDigest: report.reportDigest,
    },
    wanted,
  );
  const decisionRebind = await decisionOnlyContractRevision(
    root,
    taskId,
    state.contractDigest,
    entries,
  );
  return {
    saved: true as const,
    ...(await retainedIntent(root, taskId, operation, report.reportDigest, {
      revision: committed.revision,
      decisionId,
      payloadDigest,
    })),
    alreadyRecorded: false,
    taskId,
    next: nextAfterDecision(taskId, report),
    decisions: wanted,
    acceptance: 'not-performed' as const,
    decisionImpact,
    decisionRebind,
  };
}
