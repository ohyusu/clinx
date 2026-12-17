import { readCandidate } from './experience-candidates.js';
import { readCandidateObservation } from './candidate-observations.js';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { codeReviewOrigin } from './code-review.js';
import { addFeedback, feedbackNotRecorded, listFeedback } from './feedback.js';
import { readFeedback } from './feedback-store.js';
import { inspectHostTurn } from './review-host-turns.js';
import { inspectObservation } from './review-observations.js';
import { validateOperationReference } from './operation-reference.js';
import {
  feedbackInputSchema,
  resultFeedbackInputSchema,
  reviewExecutionRequestSchema,
  type FeedbackReport,
  type ResultFeedbackInput,
} from './schema.js';
import { readTask } from './task.js';
import { openWorkspace } from './workspace.js';

/** Also embedded in the browser. Compare the original user input, not a title,
 * a convenient current result or an acknowledgement that merely returned 2xx. */
export function resultFeedbackMatches(report: unknown, value: unknown): boolean {
  if (!report || typeof report !== 'object' || !value || typeof value !== 'object') return false;
  const r = report as Record<string, unknown>,
    input = value as Record<string, unknown>;
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, stable(x)]),
          )
        : v;
  const zh = input.locale !== 'en';
  const expected =
    input.expected ??
    (zh
      ? '未提供具体预期；需结合原需求与所选成果查证。'
      : 'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.');
  const reporter = zh ? '本机成果反馈者（未认证）' : 'Local result reviewer (unverified)';
  const context = {
    origin: input.origin,
    ...(input.work === undefined ? {} : { work: input.work }),
  };
  return (
    typeof input.id === 'string' &&
    typeof input.actual === 'string' &&
    !!input.origin &&
    r.id === input.id &&
    r.reportedAt === input.reportedAt &&
    r.actual === input.actual &&
    r.expected === expected &&
    r.reporter === reporter &&
    JSON.stringify(stable(r.resultContext)) === JSON.stringify(stable(context))
  );
}

export interface ResolvedResultFeedback {
  report: FeedbackReport;
  original: { id: string; digest: string } | null;
  originalIssue: string | null;
}

/** Resolve a human problem against a selected artifact. Declared targets and
 * recorded observations are labelled as source context, never a new observation
 * of the browser URL or a claim that the user reproduced particular steps. */
export async function resolveResultFeedback(
  root: string,
  taskId: string,
  value: unknown,
): Promise<ResolvedResultFeedback> {
  const input = resultFeedbackInputSchema.parse(value);
  const { task, taskDigest } = await readTask(await openWorkspace(root), taskId);
  const zh = input.locale === 'zh-CN';
  const t = (en: string, cn: string) => (zh ? cn : en);
  let report: FeedbackReport;
  let operation: string | undefined;
  let requestDigest: string | undefined;
  let originalIssue: string | null = null;
  const common = {
    id: input.id,
    title: Array.from(input.actual.trim().split('\n')[0]!).slice(0, 120).join(''),
    actual: input.actual,
    expected:
      input.expected ??
      t(
        'Specific expected behavior was not supplied; investigate it against the original requirement and selected result.',
        '未提供具体预期；需结合原需求与所选成果查证。',
      ),
    reporter: t('Local result reviewer (unverified)', '本机成果反馈者（未认证）'),
    reportedAt: input.reportedAt,
    resultContext: { origin: input.origin, ...(input.work ? { work: input.work } : {}) },
  };
  if (input.origin.kind === 'code-review') {
    if (input.origin.taskDigest !== taskDigest)
      throw new Error(
        'Code review requirements changed since inspection; read the selected result again',
      );
    const origin = await codeReviewOrigin(root, taskId, input.origin.selection);
    report = feedbackInputSchema.parse({
      ...common,
      observedTaskDigest: input.origin.taskDigest,
      codeReview: origin,
      target: {
        identity: t('Recorded AI file change: ', '已记录的 AI 文件改动：') + origin.path,
        revision: input.origin.selection.outputDigest,
        environment: t(
          'Archived output; current working-tree behavior has not been observed.',
          '归档产出；尚未观察当前工作区的实际行为。',
        ),
      },
      steps: [
        t(
          'Source inspection guide, not confirmed reproduction: inspect operation ',
          '来源核对指引，并非已确认的复现步骤：核对操作 ',
        ) +
          input.origin.selection.operation +
          ', ' +
          input.origin.selection.itemId +
          ', ' +
          input.origin.selection.changeIndex,
      ],
      references: [],
    });
    operation = input.origin.selection.operation;
  } else if (input.origin.kind === 'candidate') {
    const origin = input.origin;
    const saved = await readCandidate(root, taskId, origin.id);
    if (saved.state !== 'available' || !saved.manifest || saved.digest !== origin.digest)
      throw new Error(
        'Selected candidate changed since inspection; read its original record again',
      );
    const candidate = saved.manifest.input;
    const component = candidate.components.find((row) => row.id === origin.component);
    if (!component) throw new Error('Selected component is not part of this candidate');
    const componentIds = origin.components ?? [origin.component];
    if (
      !componentIds.includes(origin.component) ||
      new Set(componentIds).size !== componentIds.length ||
      componentIds.some((id) => !candidate.components.some((item) => item.id === id))
    )
      throw new Error('The selected original component composition is invalid.');
    const selectedComponents = candidate.components.filter((item) =>
      componentIds.includes(item.id),
    );
    if (origin.observation) {
      const observed = await readCandidateObservation(root, taskId, origin.observation.id);
      if (
        observed.state !== 'available' ||
        observed.digest !== origin.observation.digest ||
        !observed.manifest ||
        canonical(observed.manifest.input.candidate) !==
          canonical({ id: origin.id, digest: origin.digest }) ||
        !componentIds.every((id) => observed.components.some((row) => row.id === id))
      )
        throw new Error(
          'Selected runtime observation changed or belongs to a different candidate component',
        );
    }
    report = feedbackInputSchema.parse({
      ...common,
      observedTaskDigest: saved.manifest.capturedInputs.taskDigest,
      target: {
        identity:
          t('Registered candidate: ', '已登记成果：') +
          candidate.title +
          ' / ' +
          selectedComponents.map((item) => item.title).join(' + '),
        revision: origin.digest,
        environment: t(
          'Pinned candidate record; the user report is not a new runtime observation.',
          '固定的成果档案；用户描述不构成新的运行观察。',
        ),
      },
      steps: [
        t(
          'Source inspection guide, not confirmed reproduction: inspect candidate ',
          '来源核对指引，并非已确认的复现步骤：核对成果 ',
        ) +
          origin.id +
          ' / ' +
          componentIds.join(', '),
      ],
      references: [],
    });
    if (candidate.producer.kind === 'work') {
      operation = candidate.producer.id;
      requestDigest = candidate.producer.requestDigest;
    }
  } else if (input.origin.kind === 'scenario') {
    const origin = input.origin;
    if (taskDigest !== origin.taskDigest)
      throw new Error(
        'Scenario requirement changed since inspection; read the selected scenario again',
      );
    const scenario = task.scenarios?.find((row) => row.id === origin.id);
    if (!scenario) throw new Error('Selected scenario is no longer declared');
    report = feedbackInputSchema.parse({
      ...common,
      scenario: scenario.id,
      observedTaskDigest: input.origin.taskDigest,
      target: {
        identity: t('Declared scenario: ', '已声明场景：') + scenario.title,
        revision: input.origin.taskDigest,
        environment: t(
          'Requirement declaration; actual execution target was not supplied.',
          '需求声明；尚未提供实际执行目标。',
        ),
      },
      steps: [
        t(
          'Source inspection guide, not confirmed reproduction: read the declaration for scenario ',
          '来源核对指引，并非已确认的复现步骤：读取场景声明 ',
        ) + scenario.id,
      ],
      references: [],
    });
    operation = input.work?.id;
  } else {
    const origin = input.origin;
    const inspected = await inspectObservation(root, taskId, origin.id);
    const entry = inspected.records[0];
    if (!entry?.record || entry.recordSha256 !== origin.sha256)
      throw new Error(
        'Selected observation changed since inspection; read its original record again',
      );
    const record = entry.record,
      observation = record.observation;
    report = feedbackInputSchema.parse({
      ...common,
      ...(observation.scenario ? { scenario: observation.scenario } : {}),
      observedTaskDigest: record.capturedInputs.taskDigest,
      target: {
        identity:
          t('Recorded observation target: ', '原观察记录目标：') + observation.target.identity,
        revision: observation.target.revision,
        environment: t(
          'Historical record; current execution target was not independently checked.',
          '历史记录；未独立核对本次实际执行目标。',
        ),
        ...(observation.target.dataIdentity
          ? { dataIdentity: observation.target.dataIdentity }
          : {}),
      },
      steps: [
        t(
          'Source inspection guide, not confirmed reproduction: read observation ',
          '来源核对指引，并非已确认的复现步骤：读取观察记录 ',
        ) + origin.id,
      ],
      references: [{ kind: 'observation', id: origin.id, sha256: origin.sha256 }],
    });
    if (observation.operation) {
      try {
        const checked = await validateOperationReference(root, taskId, observation.operation);
        const bytes = await readBounded(
          await boundedPath(
            root,
            `.clinx/review-operations/${taskId}/${checked.reference.id}/request.json`,
          ),
          256 * 1024,
        );
        const request = reviewExecutionRequestSchema.parse(JSON.parse(bytes.toString('utf8')));
        if (
          request.taskId !== taskId ||
          request.input.id !== checked.reference.id ||
          sha256(canonical(request)) !== checked.reference.requestDigest
        )
          throw new Error('Referenced check changed during result feedback inspection');
        operation = request.input.work?.id;
        requestDigest = request.input.work?.digest;
      } catch (error) {
        originalIssue = String(error).slice(0, 2048);
      }
    }
  }
  if (input.work && operation !== input.work.id)
    throw new Error(
      'Selected AI work does not match this result source; no unrelated work was substituted',
    );
  let original: ResolvedResultFeedback['original'] = null;
  if (operation) {
    try {
      const work = await inspectHostTurn(root, taskId, operation);
      if (requestDigest && sha256(canonical(work.request)) !== requestDigest)
        throw new Error('The check belongs to a changed original AI request');
      if (!work.continuationBasis || work.previousOperation?.issue)
        throw new Error(
          'Original AI work is active, unknown or unavailable; inspect it before repair',
        );
      if (
        input.origin.kind === 'scenario' &&
        work.request.input.scenario &&
        work.request.input.scenario !== input.origin.id
      )
        throw new Error('Selected AI work belongs to another scenario');
      original = work.continuationBasis;
    } catch (error) {
      originalIssue = String(error).slice(0, 2048);
    }
  }
  if (input.work && (!original || canonical(original) !== canonical(input.work)))
    throw new Error('Selected AI work changed since inspection; read its original record again');
  if (!original && !originalIssue)
    originalIssue = t(
      'This result has no verified original AI work. Record the problem or select its actual execution context.',
      '此成果尚未关联可核对的原 AI 工作。可先记录问题，或补充其实际执行上下文。',
    );
  const after = await readTask(await openWorkspace(root), taskId);
  if (after.taskDigest !== taskDigest)
    throw new Error('Task changed during result feedback inspection; read the result again');
  return { report, original, originalIssue };
}

/** Record only. This path deliberately has no native host access. Identical
 * existing submissions retain their original source bytes even after changes. */
export async function addResultFeedback(root: string, taskId: string, value: unknown) {
  const input: ResultFeedbackInput = resultFeedbackInputSchema.parse(value);
  let report: FeedbackReport | undefined;
  try {
    const saved = await readFeedback(root, taskId, input.id);
    if (!resultFeedbackMatches(saved.report, input))
      throw new Error(
        'Result feedback ID already exists with different input; inspect the original save',
      );
    report = saved.report;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!report) report = (await resolveResultFeedback(root, taskId, input)).report;
  await addFeedback(root, taskId, report);
  const saved = await listFeedback(root, taskId, input.id);
  if ('records' in saved || !resultFeedbackMatches(saved.report, input))
    throw new Error('Saved result feedback could not be matched to the original submission');
  return saved;
}

/** Only used after a rejected record-only submission. Missing individual event
 * files, partial directories, an existing repair claim or lock failure are not
 * proof that nothing was recorded. This does not retry the write. */
export async function resultFeedbackNotRecorded(
  root: string,
  taskId: string,
  value: unknown,
): Promise<boolean> {
  try {
    const input = resultFeedbackInputSchema.parse(value);
    return feedbackNotRecorded(root, taskId, input.id);
  } catch {
    return false;
  }
}
