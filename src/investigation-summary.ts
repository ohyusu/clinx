import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { hostWorkIndex } from './host-work.js';
import { readHostTurn } from './host-turn-records.js';
import { readInvestigationInput } from './investigation-inputs.js';
import { parseInvestigation } from './investigations.js';
import { recordedInvestigationChoices } from './investigation-decisions.js';
import { parseTask, type HostWorkIndex, type InvestigationSummary } from './schema.js';
import { taskPath } from './task.js';

type ChoiceState = NonNullable<InvestigationSummary['choiceState']>;
export type { InvestigationSummary } from './schema.js';

// Ordering is deliberately over every browser/terminal operation, not just
// successful investigations. A later unknown or ordinary operation must never
// make an older successful report look like the next piece of current work.
function metadata(index: HostWorkIndex) {
  return canonical({
    records: index.records.map(({ kind, id, requestDigest, createdAt, state, turn }) => ({
      kind,
      id,
      requestDigest,
      createdAt,
      state,
      turn,
    })),
    issues: index.issues,
    truncated: index.truncated,
    inspected: index.inspected,
  });
}

/** A bounded navigation read, never a current-context or conclusion verdict.
 * Only one complete newest native report is opened; projects, citations and
 * material bodies are not scanned. The result page performs those checks. */
export async function investigationSummary(
  root: string,
  task: string,
  index?: HostWorkIndex,
): Promise<InvestigationSummary> {
  taskPath(task);
  const base = {
    kind: 'investigation-summary' as const,
    taskId: task,
    sourceReview: 'not-performed' as const,
    issue: null,
  };
  try {
    const before = index ?? (await hostWorkIndex(root, task));
    if (before.truncated || before.issues.length)
      throw new Error('Operation history is incomplete; no latest investigation was inferred');
    if (!before.records.length) return { ...base, state: 'none' };
    const newestTime = Math.max(...before.records.map((record) => Date.parse(record.createdAt))),
      newest = before.records.filter((record) => Date.parse(record.createdAt) === newestTime);
    if (!Number.isFinite(newestTime) || newest.length !== 1)
      throw new Error('Newest operation ordering is ambiguous; inspect the original operations');
    const candidate = newest[0]!;
    if (candidate.kind !== 'browser' || candidate.purpose !== 'investigate')
      return { ...base, state: 'none' };
    if (candidate.state !== 'completed')
      throw new Error('The newest investigation has no confirmed completed report');
    const archived = await readHostTurn(root, task, candidate.id),
      selection = archived.request.input.investigation;
    if (
      archived.request.input.purpose !== 'investigate' ||
      !selection ||
      sha256(canonical(archived.request)) !== candidate.requestDigest ||
      archived.state !== 'completed' ||
      archived.result?.state !== 'completed' ||
      archived.continuationIssue ||
      archived.outputIssue ||
      !archived.output ||
      archived.output.incomplete ||
      !archived.result?.outputDigest
    )
      throw new Error('The newest investigation archive is unavailable or incomplete');
    const messages = archived.output.messages.filter((message) => message.phase === 'final_answer');
    if (messages.length !== 1 || messages[0]!.truncated)
      throw new Error('The newest investigation needs exactly one complete final answer');
    const message = messages[0]!,
      report = parseInvestigation(message.text),
      input = await readInvestigationInput(root, task, selection);
    if (
      report.taskId !== task ||
      report.basisDigest !== archived.request.input.expectedDigest ||
      report.findings.length !== input.questions.length ||
      input.questions.some(
        (_question, questionIndex) =>
          !report.findings.some((finding) => finding.questionIndex === questionIndex),
      )
    )
      throw new Error('The newest investigation does not match its original questions or task');
    const reportDigest = sha256(
      canonical({
        operation: candidate.id,
        report,
        input: input.selection,
        requestDigest: sha256(canonical(archived.request)),
        outputDigest: archived.result.outputDigest,
        messageId: message.id,
      }),
    );
    let choiceState: ChoiceState = 'unavailable',
      issue: string | null = null;
    try {
      const path = await boundedPath(root, `${taskPath(task)}/contract.json`),
        bytes = await readBounded(path, 1024 * 1024),
        contract = parseTask(JSON.parse(bytes.toString('utf8')));
      if (contract.id !== task) throw new Error('Task ID does not match its directory');
      choiceState = recordedInvestigationChoices(
        { operation: candidate.id, reportDigest, report, input },
        contract,
      ).state;
      if (!(await readBounded(path, 1024 * 1024)).equals(bytes))
        throw new Error('Saved choices changed during this read');
    } catch {
      choiceState = 'unavailable';
      issue = 'Saved choices could not be checked; the report remains historical context';
    }
    // Recheck both the exact archive and all ordering metadata. Neither a new
    // operation nor a replacement final reply may silently revive an old link.
    const after = await readHostTurn(root, task, candidate.id);
    await readInvestigationInput(root, task, selection);
    if (
      canonical(after) !== canonical(archived) ||
      metadata(await hostWorkIndex(root, task)) !== metadata(before)
    )
      throw new Error('Operation records changed during investigation summary reading; read again');
    return {
      ...base,
      state: 'available',
      operation: candidate.id,
      createdAt: candidate.createdAt,
      finishedAt: archived.result.finishedAt,
      questions: input.questions.length,
      choiceState,
      issue,
    };
  } catch (error) {
    return { ...base, state: 'unavailable', issue: String(error).slice(0, 1024) };
  }
}
