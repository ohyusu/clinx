import { readHostTurn } from './host-turn-records.js';
import { codeReviewOriginSchema, codeReviewSelectionSchema } from './schema.js';
import { openWorkspace } from './workspace.js';
import { readTask } from './task.js';

/** Only an already committed host output is selectable. Paths stay literal:
 * this never reads the named working-tree file or treats a patch as applied. */
export async function codeReviewOrigin(root: string, taskId: string, value: unknown) {
  const selection = codeReviewSelectionSchema.parse(value);
  const saved = await readHostTurn(root, taskId, selection.operation);
  if (
    saved.outputSource !== 'archive' ||
    saved.outputIssue ||
    !saved.output ||
    saved.result?.outputDigest !== selection.outputDigest
  )
    throw new Error('Selected AI output is unavailable or changed; reopen the recorded file');
  const groups = saved.output.fileChanges.filter((group) => group.id === selection.itemId);
  const group = groups.length === 1 ? groups[0] : undefined;
  const change = group?.changes[selection.changeIndex];
  if (!group || !change) throw new Error('Selected file-change record is unavailable');
  let excerpt = change.diff.slice(0, 8192);
  if (excerpt.length < change.diff.length && /[\uD800-\uDBFF]$/.test(excerpt))
    excerpt = excerpt.slice(0, -1);
  return codeReviewOriginSchema.parse({
    selection,
    path: change.path,
    movePath: change.movePath ?? null,
    kind: change.kind,
    status: group.status,
    excerpt,
    truncated: change.truncated || excerpt.length < change.diff.length,
  });
}

export async function previewCodeReview(root: string, taskId: string, selection: unknown) {
  const origin = await codeReviewOrigin(root, taskId, selection);
  const { taskDigest } = await readTask(await openWorkspace(root), taskId);
  return { origin, taskDigest };
}
