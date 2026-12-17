import { realpath } from 'node:fs/promises';
import { boundedPath, canonical, readJson } from './files.js';
import { parseTask } from './schema.js';
import { readCheckpoint, taskPath } from './task.js';

// A fresh read of saved declarations and notes, deliberately without source
// fingerprints, reference resolution, evidence, or an applicability verdict.
// It must never be substituted for context(), delivery(), or execution binding.
export async function reviewSavedContext(root: string, id: string) {
  root = await realpath(root);
  const path = `${taskPath(id)}/contract.json`;
  const readContract = async () => {
    const task = parseTask(await readJson(await boundedPath(root, path)));
    if (task.id !== id) throw new Error('Task ID does not match its directory');
    return task;
  };
  const task = await readContract();
  const saved = await readCheckpoint(root, id);
  // Re-read these small local records so concurrent contract/checkpoint changes
  // cannot publish an unnoticed mixture. An unreadable newest note is retained
  // as a gap by readCheckpoint; never replace it with an older healthy note.
  if (canonical(task) !== canonical(await readContract()))
    throw new Error('Saved task changed while reading; refresh to read it again');
  if (canonical(saved) !== canonical(await readCheckpoint(root, id)))
    throw new Error('Saved progress changed while reading; refresh to read it again');
  return {
    kind: 'saved-task-context' as const,
    task: { id: task.id, title: task.title, outcome: task.outcome, mode: task.mode },
    checkpoint: saved.checkpoint,
    sequence: saved.sequence,
    issues: saved.issues,
    sourceReview: 'not-performed' as const,
  };
}
