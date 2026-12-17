import { lstat } from 'node:fs/promises';
import { currentConfiguration, replaceConfiguration } from './workspace-config.js';
import { boundedPath, canonical, readBounded, sha256, sourceRoots, withLock } from './files.js';
import {
  parseTask,
  reviewCheckInputSchema,
  reviewCheckSaveSchema,
  validateConfig,
} from './schema.js';
import { inspect } from './inspect.js';
import { listTasks, taskPath } from './task.js';

// A bounded navigation index, not an atomic dependency graph or a save-time guard.
export async function reviewCheckReferences(root: string, check: string, after?: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(check)) throw new Error('Invalid check ID');
  const page = await listTasks(root, { limit: 50, ...(after === undefined ? {} : { after }) });
  const references: { id: string; title: string; conditions: number; contractDigest: string }[] =
    [];
  const issues: { id: string; error: string }[] = [];
  for (const item of page.tasks) {
    try {
      const original = JSON.parse(
        (
          await readBounded(
            await boundedPath(root, `${taskPath(item.id)}/contract.json`),
            256 * 1024,
          )
        ).toString('utf8'),
      );
      const task = parseTask(original);
      if (task.id !== item.id) throw new Error('Task ID does not match its directory');
      const conditions = (task.obligations ?? []).filter(
        (o) => 'checks' in o && o.checks.includes(check),
      ).length;
      if (conditions)
        references.push({
          id: task.id,
          title: task.title.slice(0, 1024),
          conditions,
          contractDigest: sha256(canonical(original)),
        });
    } catch (error) {
      issues.push({ id: item.id.slice(0, 256), error: String(error).slice(0, 1024) });
    }
  }
  return {
    check,
    scanned: page.tasks.length,
    references,
    issues,
    nextAfter: page.nextAfter,
    snapshot: false,
    executed: false,
  };
}

export async function reviewCheckCatalog(root: string) {
  const state = await currentConfiguration(root);
  let discovery = null,
    discoveryIssue = null;
  try {
    discovery = await inspect(state.root);
  } catch (error) {
    discoveryIssue = String(error);
  }
  return {
    config: state.config,
    configDigest: state.digest,
    discovery,
    discoveryIssue,
    executed: false,
  };
}

async function prepare(root: string, value: unknown) {
  const input = reviewCheckInputSchema.parse(value),
    state = await currentConfiguration(root);
  if (input.expectedConfigDigest !== state.digest)
    throw new Error('Workspace configuration changed since inspection; reload before saving');
  const position = state.config.checks.findIndex((check) => check.id === input.editId);
  if (input.editId !== null && (position < 0 || input.check.id !== input.editId))
    throw new Error('Check revision requires an existing unchanged check ID');
  const checks = [...((state.original.checks ?? []) as unknown[])];
  if (input.editId === null) checks.push(input.check);
  else checks[position] = input.check;
  const next = { ...state.original, checks },
    config = validateConfig(next);
  const source = config.sources.find((source) => source.id === input.check.source)!;
  const roots = await sourceRoots(state.root, { ...config, sources: [source] });
  const sourceRoot = roots.get(source.id)!;
  const cwd = await boundedPath(sourceRoot, input.check.cwd);
  if (!(await lstat(cwd)).isDirectory())
    throw new Error('Check working directory is not a directory');
  if (input.check.result.format === 'junit' && input.check.result.from === 'files')
    for (const path of input.check.result.paths) await boundedPath(cwd, path, true);
  const snapshot = { input, sourceRoot, cwd };
  return {
    state,
    input,
    next,
    preview: {
      check: input.check,
      previous: position < 0 ? null : state.config.checks[position],
      sourceRoot,
      cwd,
      digest: sha256(canonical(snapshot)),
      executed: false,
      readiness: 'not-checked',
    },
  };
}

export async function previewCheckDefinition(root: string, value: unknown) {
  return (await prepare(root, value)).preview;
}

export async function saveCheckDefinition(root: string, value: unknown) {
  const { expectedPreviewDigest, ...input } = reviewCheckSaveSchema.parse(value);
  const before = await prepare(root, input);
  if (before.preview.digest !== expectedPreviewDigest)
    throw new Error('Check definition changed since inspection; preview again');
  return withLock(before.state.root, async () => {
    const { state, next, preview } = await prepare(before.state.root, input);
    if (preview.digest !== expectedPreviewDigest)
      throw new Error('Check locations changed since inspection; preview again');
    if (input.editId !== null && canonical(preview.previous) === canonical(preview.check))
      return { check: input.check.id, path: 'clinx.config.json', unchanged: true, revision: null };
    return {
      check: input.check.id,
      ...(await replaceConfiguration(state, next, input.reason, { check: input.check.id })),
    };
  });
}
