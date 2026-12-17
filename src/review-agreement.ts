import { boundedPath, canonical, readJson, sha256 } from './files.js';
import { openWorkspace } from './workspace.js';
import { addTask, reviseTask, taskPath } from './task.js';
import { parseTask, reviewTaskInputSchema, reviewTaskIntakeInputSchema } from './schema.js';
import { inspect } from './inspect.js';

export async function reviewAgreement(root: string, id?: string) {
  const workspace = await openWorkspace(root);
  const original =
    id === undefined
      ? null
      : await readJson(await boundedPath(workspace.root, `${taskPath(id)}/contract.json`));
  const task = original === null ? null : parseTask(original);
  if (task && task.id !== id) throw new Error('Task ID does not match its directory');
  const discovery = await inspect(workspace.root);
  return {
    workspace: {
      name: workspace.config.name,
      ...(workspace.config.displayName ? { displayName: workspace.config.displayName } : {}),
      sources: workspace.config.sources,
      configDigest: sha256(canonical(workspace.config)),
    },
    task,
    discovery,
    contractDigest: original === null ? null : sha256(canonical(original)),
  };
}
export async function saveReviewAgreement(root: string, id: string | undefined, value: unknown) {
  if (value && typeof value === 'object' && 'intake' in value) {
    if (id !== undefined) throw new Error('Original request intake can only create a new task');
    const input = reviewTaskIntakeInputSchema.parse(value);
    const workspace = await openWorkspace(root);
    // The display label is an excerpt, not AI analysis. Preserve all original bytes
    // in intake.text and outcome; never infer implementation scope or acceptance.
    const firstLine = input.intake.text.trim().split(/[\r\n\u2028\u2029]/, 1)[0] ?? '';
    const title = Array.from(firstLine.replace(/\s+/g, ' ')).slice(0, 80).join('');
    return addTask(
      workspace,
      {
        version: 1,
        id: input.intake.id,
        title,
        outcome: input.intake.text,
        intake: { text: input.intake.text, state: 'needs-review' },
        sources: input.intake.sources,
        mode: 'design',
        scope: [
          input.intake.locale === 'zh-CN'
            ? '梳理原始需求，提出可审阅的改动范围、待澄清问题与验收草案。'
            : 'Clarify the original request and propose scope, open questions and acceptance criteria for review.',
        ],
      },
      { expectedConfigDigest: input.expectedConfigDigest, identicalRetry: true },
    );
  }
  const input = reviewTaskInputSchema.parse(value);
  const workspace = await openWorkspace(root);
  if (id === undefined) {
    if (input.confirmIntake)
      throw new Error('A structured new task has no original intake to review');
    if (input.expectedContractDigest !== null)
      throw new Error('A new task must not name a previous agreement');
    return addTask(
      workspace,
      {
        version: 1,
        ...input.edit,
        ...(input.originalRequest
          ? { intake: { text: input.originalRequest, state: 'reviewed' } }
          : {}),
      },
      {
        expectedConfigDigest: input.expectedConfigDigest,
        identicalRetry: true,
      },
    );
  }
  if (input.originalRequest !== undefined)
    throw new Error('A revision preserves the original intake; it cannot replace it');
  if (input.edit.id !== id) throw new Error('Revision cannot change task ID');
  if (input.expectedContractDigest === null)
    throw new Error('Revision requires the inspected agreement digest');
  if (!input.reason?.trim()) throw new Error('Revision reason is required');
  const previous = parseTask(
    await readJson(await boundedPath(workspace.root, `${taskPath(id)}/contract.json`)),
  );
  if (input.confirmIntake && !previous.intake)
    throw new Error('This task has no original intake to review');
  // Only the form's declared fields change. Omitted references, decisions, scenarios and
  // verification plans stay on their existing owner, rather than disappearing.
  return reviseTask(
    workspace,
    id,
    {
      ...previous,
      ...input.edit,
      ...(input.confirmIntake && previous.intake
        ? { intake: { ...previous.intake, state: 'reviewed' } }
        : {}),
    },
    input.reason,
    {
      expectedConfigDigest: input.expectedConfigDigest,
      expectedContractDigest: input.expectedContractDigest,
    },
  );
}
