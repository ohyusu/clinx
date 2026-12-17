import { opendir } from 'node:fs/promises';
import { boundedPath, canonical, compareText, readBounded, sha256 } from './files.js';
import { resolveContextPolicy } from './context-policy.js';
import { parseTask, validateTask, type WorkspaceConfig } from './schema.js';
import { taskPath } from './task.js';

const MAX_CURRENT_TASKS = 1024;
const MAX_TASK_ENTRIES = 4096;
const MAX_CONTRACT_BYTES = 256 * 1024;
const MAX_ALL_CONTRACT_BYTES = 8 * 1024 * 1024;

// Inspect only current contracts. History is never rewritten or treated as current
// authority. A bounded complete scan is required; a partial page cannot authorize
// a source-set change for older contracts that omitted an explicit source scope.
export async function inspectWorkspaceTaskScope(
  root: string,
  previous: WorkspaceConfig | null,
  next: WorkspaceConfig,
  options: { validateContext?: boolean } = {},
) {
  const names: string[] = [];
  try {
    const directory = await opendir(await boundedPath(root, 'clinx/tasks'));
    let entries = 0;
    for await (const entry of directory) {
      if (++entries > MAX_TASK_ENTRIES)
        throw new Error('Too many task entries to establish workspace definition impact');
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      taskPath(entry.name);
      names.push(entry.name);
      if (names.length > MAX_CURRENT_TASKS)
        throw new Error('Too many current tasks to establish workspace definition impact');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  names.sort(compareText);
  const previousSources = previous?.sources.map((source) => source.id).sort(compareText);
  const nextSources = next.sources.map((source) => source.id).sort(compareText);
  const implicit: string[] = [];
  const records: { id: string; digest: string }[] = [];
  let bytes = 0;
  for (const id of names) {
    try {
      const raw = await readBounded(
        await boundedPath(root, taskPath(id) + '/contract.json'),
        MAX_CONTRACT_BYTES,
      );
      bytes += raw.length;
      if (bytes > MAX_ALL_CONTRACT_BYTES)
        throw new Error('Current task contracts exceed the workspace definition inspection budget');
      const task = parseTask(JSON.parse(raw.toString('utf8')));
      if (task.id !== id) throw new Error('Task ID does not match its directory');
      if (!task.sources) {
        implicit.push(id);
        if (previous === null || canonical(previousSources) !== canonical(nextSources))
          throw new Error(
            'This task has implicit sources; review ' +
              taskPath(id) +
              '/contract.json and explicitly select sources with task revise before changing the workspace source set',
          );
      }
      // Removing a selected source/check, or moving a check outside a task's
      // selected sources, must not leave an existing contract silently invalid.
      validateTask(task, next);
      if (options.validateContext) await resolveContextPolicy({ root, config: next }, task);
      records.push({ id, digest: sha256(raw) });
    } catch (error) {
      throw new Error('Workspace configuration cannot preserve task ' + id + ': ' + String(error));
    }
  }
  return {
    inspected: records.length,
    explicit: records.length - implicit.length,
    implicit,
    preserved: true as const,
    digest: sha256(canonical(records)),
  };
}
