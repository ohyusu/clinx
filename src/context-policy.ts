import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { realpathSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { boundedPath, canonical, inside, sha256, sourceRoots } from './files.js';
import type { Source, TaskContract, WorkspaceConfig } from './schema.js';

type TaskReference = TaskContract['context'][number];
type WorkspaceReference = WorkspaceConfig['context'][number];
type WorkspaceLocation = { root: string; config: WorkspaceConfig };
export type ContextPolicy = {
  enabled: boolean;
  taskContext: TaskReference[];
  workspaceContext: WorkspaceReference[];
  // Runtime locators only. These absolute paths are not part of the portable digest.
  excludedFiles: Set<string>;
  excluded: (
    ({ origin: 'task' } & TaskReference) | ({ origin: 'workspace' } & WorkspaceReference)
  )[];
  digest: string;
};
const annotated = (reference: TaskReference | WorkspaceReference) =>
  reference.role !== undefined || reference.use !== undefined;

// Ask the filesystem which spelling an existing path uses. Lowercasing would
// wrongly exclude distinct files on case-sensitive volumes. Keep any missing
// suffix so a directory exclusion still applies to future descendants.
function diskSpelling(path: string): string {
  let current = path;
  for (;;) {
    try {
      return resolve(realpathSync.native(current), relative(current, path));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const parent = dirname(current);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || current === parent) throw error;
      current = parent;
    }
  }
}

/** Controls clinx's own reads and context packaging, never native host permissions.
 * No file content is read here; lexical boundaries and symlink checks precede use. */
export async function resolveContextPolicy(
  workspace: WorkspaceLocation,
  task: TaskContract,
  options: { sourceScope?: 'all-selected' | 'references' } = {},
): Promise<ContextPolicy> {
  const selected = new Set(task.sources ?? workspace.config.sources.map((source) => source.id));
  const shared = workspace.config.context.filter((ref) => !ref.source || selected.has(ref.source));
  const enabled = [...task.context, ...shared].some(annotated);
  if (!enabled)
    return {
      enabled: false,
      taskContext: task.context,
      workspaceContext: shared,
      excludedFiles: new Set(),
      excluded: [],
      digest: sha256(canonical({ version: 1, enabled: false })),
    };
  try {
    // A policy cannot repair ambiguous project identities. Retain the existing
    // source-root alias rejection rather than pretending one alias is excluded.
    // A material-only diagnostic need not resolve an unrelated offline checkout.
    // It still resolves every referenced source, including exclusions, together
    // to reject aliases before any material content is read. Binding/execution
    // callers retain the strict all-selected default.
    const referenced = new Set([...task.context, ...shared].flatMap((ref) => ref.source ?? []));
    const scope = options.sourceScope === 'references' ? referenced : selected;
    const roots = await sourceRoots(workspace.root, {
      ...workspace.config,
      sources: workspace.config.sources.filter((source) => scope.has(source.id)),
    });
    const locate = async (ref: TaskReference | WorkspaceReference) => {
      let root = workspace.root;
      if (ref.source) {
        if (!roots.has(ref.source)) {
          const source = workspace.config.sources.find((item) => item.id === ref.source);
          if (!source) throw new Error(`Unknown context source: ${ref.source}`);
          const resolved = await sourceRoots(workspace.root, {
            ...workspace.config,
            sources: [source],
          });
          roots.set(ref.source, resolved.get(ref.source)!);
        }
        root = roots.get(ref.source)!;
      }
      // An absent exclusion still prevents that exact future location/subtree
      // from entering a read. Symlinks and escapes remain explicit failures.
      return boundedPath(root, ref.path, true);
    };
    const excluded: ContextPolicy['excluded'] = [
      ...shared
        .filter((ref) => ref.use === 'exclude')
        .map((ref) => ({ ...ref, origin: 'workspace' as const })),
      ...task.context
        .filter((ref) => ref.use === 'exclude')
        .map((ref) => ({ ...ref, origin: 'task' as const })),
    ];
    const excludedFiles = new Set<string>();
    for (const ref of excluded) {
      const file = await locate(ref);
      try {
        const info = await lstat(file);
        if (info.isFile() && info.nlink > 1)
          throw new Error(`Hard-linked context exclusion is ambiguous: ${ref.path}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      excludedFiles.add(file);
      excludedFiles.add(diskSpelling(file));
    }
    const policy: ContextPolicy = {
      enabled: true,
      taskContext: [],
      workspaceContext: [],
      excludedFiles,
      excluded,
      digest: '',
    };
    if (
      isContextExcluded(policy, resolve(workspace.root, 'clinx.config.json')) ||
      isContextExcluded(policy, resolve(workspace.root, 'clinx/tasks', task.id, 'contract.json'))
    )
      throw new Error('Context policy conflicts with required task or configuration metadata');
    // Resolve all spellings before applying precedence: a task include never
    // overrides a shared exclusion of the same location.
    for (const ref of task.context)
      if (ref.use !== 'exclude' && !isContextExcluded(policy, await locate(ref)))
        policy.taskContext.push(ref);
    for (const ref of shared)
      if (ref.use !== 'exclude' && !isContextExcluded(policy, await locate(ref)))
        policy.workspaceContext.push(ref);
    policy.digest = sha256(
      canonical({
        version: 1,
        taskContext: policy.taskContext,
        workspaceContext: policy.workspaceContext,
        excluded: policy.excluded,
      }),
    );
    return policy;
  } catch (error) {
    throw new Error(`Context policy cannot establish readable scope: ${String(error)}`);
  }
}

/** Excluded directory descendants and equivalent normalized spellings stay out. */
export function isContextExcluded(policy: ContextPolicy, absolutePath: string): boolean {
  if (!isAbsolute(absolutePath))
    throw new Error('Context exclusion checks require an absolute path');
  if (!policy.excludedFiles.size) return false;
  const target = resolve(absolutePath);
  const excluded = [...policy.excludedFiles];
  if (excluded.some((file) => inside(file, target))) return true;
  const actual = diskSpelling(target);
  return actual !== target && excluded.some((file) => inside(file, actual));
}

/** Adds precise policy exclusions to a copy; never rewrites source configuration. */
export function contextPolicySource(policy: ContextPolicy, root: string, source: Source): Source {
  if (!policy.enabled || !policy.excludedFiles.size) return source;
  root = resolve(root);
  const excluded = [...policy.excludedFiles].filter(
    (file) => inside(root, file) || inside(file, root),
  );
  if (excluded.some((file) => inside(file, root)))
    throw new Error(`Context policy excludes the declared source root: ${source.id}`);
  const paths = new Set(excluded);
  for (const input of source.inputs) {
    const file = resolve(root, input);
    if (!inside(root, file)) throw new Error(`Input escapes source root: ${source.id}:${input}`);
    const actual = diskSpelling(file);
    if (excluded.some((path) => inside(path, file) || inside(path, actual)))
      throw new Error(
        `Context policy conflicts with an explicit source input: ${source.id}:${input}`,
      );
    // The fingerprint walk keeps the input's original spelling for its
    // descendants. Mirror nested exclusions under that exact prefix too.
    if (actual !== file)
      for (const path of excluded)
        if (inside(actual, path)) paths.add(resolve(file, relative(actual, path)));
  }
  return {
    ...source,
    exclude: [
      ...source.exclude,
      ...[...paths].map((file) => relative(root, file).split(sep).join('/')),
    ],
  };
}
