import { lstat, realpath } from 'node:fs/promises';
import {
  boundedPath,
  canonical,
  compareText,
  createFingerprintBudget,
  fingerprintWithPlannedConfiguration,
  readBounded,
  sha256,
  sourceRoots,
  withLock,
  writeNew,
} from './files.js';
import { contextPolicySource, isContextExcluded, resolveContextPolicy } from './context-policy.js';
import {
  validateConfig,
  workspaceDefinitionApplySchema,
  workspaceDefinitionInputSchema,
  workspaceDefinitionSchema,
  type WorkspaceConfig,
  type WorkspaceDefinition,
} from './schema.js';
import { inspectWorkspaceTaskScope } from './workspace-task-scope.js';
import { currentConfiguration, replaceConfiguration } from './workspace-config.js';

const MAX_CONTEXT_REFERENCES = 512;
const MAX_CHECKS = 512;
const MAX_CONTEXT_BYTES = 8 * 1024 * 1024;

function definitionFrom(config: WorkspaceConfig): WorkspaceDefinition {
  return workspaceDefinitionSchema.parse({
    version: config.version,
    name: config.name,
    sources: config.sources.map(({ path: _path, ...source }) => source),
    context: config.context,
    checks: config.checks,
  });
}
function definitionDigest(definition: WorkspaceDefinition) {
  return sha256(canonical(definition));
}
async function configurationOrAbsent(root: string) {
  try {
    return await currentConfiguration(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

// The export is configuration data, not source contents, execution authority or a
// secret scrubber. Command arguments and descriptions retain their exact meaning;
// callers must review the definition before sharing it.
export async function exportWorkspaceDefinition(root: string) {
  const state = await currentConfiguration(root);
  const definition = definitionFrom(state.config);
  return {
    definition,
    definitionDigest: definitionDigest(definition),
    configDigest: state.digest,
    executed: false as const,
    readiness: 'not-checked' as const,
  };
}

function idChanges<T extends { id: string }>(previous: T[], next: T[]) {
  const old = new Map(previous.map((item) => [item.id, item]));
  const current = new Map(next.map((item) => [item.id, item]));
  return {
    added: next
      .filter((item) => !old.has(item.id))
      .map((item) => item.id)
      .sort(compareText),
    removed: previous
      .filter((item) => !current.has(item.id))
      .map((item) => item.id)
      .sort(compareText),
    changed: next
      .filter((item) => old.has(item.id) && canonical(old.get(item.id)) !== canonical(item))
      .map((item) => item.id)
      .sort(compareText),
  };
}
function configurationChanges(previous: WorkspaceConfig | null, next: WorkspaceConfig) {
  const oldSources = (previous?.sources ?? []).map(({ path: _path, ...source }) => source);
  const newSources = next.sources.map(({ path: _path, ...source }) => source);
  return {
    name: previous?.name !== next.name,
    context: canonical(previous?.context ?? []) !== canonical(next.context),
    sources: {
      ...idChanges(oldSources, newSources),
      rebound: next.sources
        .filter((source) => {
          const old = previous?.sources.find((item) => item.id === source.id);
          return old !== undefined && old.path !== source.path;
        })
        .map((source) => source.id)
        .sort(compareText),
    },
    checks: idChanges(previous?.checks ?? [], next.checks),
  };
}

async function prepare(root: string, value: unknown) {
  const input = workspaceDefinitionInputSchema.parse(value);
  root = await realpath(root);
  const state = await configurationOrAbsent(root);
  if ((state?.digest ?? null) !== input.expectedConfigDigest)
    throw new Error('Workspace configuration changed since inspection; reload before applying');
  if (input.definition.context.length > MAX_CONTEXT_REFERENCES)
    throw new Error('Too many workspace context references to inspect');
  if (input.definition.checks.length > MAX_CHECKS)
    throw new Error('Too many workspace checks to inspect');
  const bindings = new Map<string, string>();
  const sourceIds = new Set(input.definition.sources.map((source) => source.id));
  for (const binding of input.bindings) {
    if (!sourceIds.has(binding.source))
      throw new Error('Unknown source binding: ' + binding.source);
    if (bindings.has(binding.source))
      throw new Error('Duplicate source binding: ' + binding.source);
    bindings.set(binding.source, binding.path);
  }
  const sources = input.definition.sources.map((source) => {
    const path = bindings.get(source.id);
    if (path === undefined) throw new Error('Missing source binding: ' + source.id);
    return { ...source, path };
  });
  const next = {
    ...(state?.config.$schema === undefined ? {} : { $schema: state.config.$schema }),
    ...input.definition,
    sources,
  };
  const config = validateConfig(next);
  const mode =
    state === null
      ? ('create' as const)
      : canonical(state.config) === canonical(config)
        ? ('unchanged' as const)
        : ('replace' as const);
  const plannedBytes =
    mode === 'unchanged' ? state!.bytes : Buffer.from(JSON.stringify(config, null, 2) + '\n');
  const plannedMode = state === null ? 0o600 : (await lstat(state.path)).mode & 0o777;
  const roots = await sourceRoots(root, config);
  // Reuse the established context policy with an in-memory, non-authorizing
  // continuity contract. It is never written, listed or submitted to a host.
  const policy = await resolveContextPolicy(
    { root, config },
    {
      version: 1,
      id: 'workspace-definition',
      title: 'Workspace definition inspection',
      outcome: 'Inspect declared local bindings',
      sources: config.sources.map((source) => source.id),
      scope: ['Declared workspace inputs'],
      invariants: [],
      authority: [],
      decisions: [],
      context: [],
      mode: 'review',
      nonGoals: [],
    },
  );
  const context = [];
  let contextBytes = 0;
  for (const ref of config.context) {
    const base = ref.source === undefined ? root : roots.get(ref.source)!;
    const resolved = await boundedPath(base, ref.path, true);
    const excluded = ref.use === 'exclude' || isContextExcluded(policy, resolved);
    let digest: string | null = null;
    if (!excluded) {
      const bytes = await readBounded(resolved);
      contextBytes += bytes.length;
      if (contextBytes > MAX_CONTEXT_BYTES)
        throw new Error('Workspace context exceeds the definition inspection budget');
      digest = sha256(bytes);
    }
    context.push({
      source: ref.source ?? null,
      path: ref.path,
      resolved,
      digest,
      state: excluded ? ('excluded' as const) : ('included' as const),
    });
  }
  const budget = createFingerprintBudget();
  const inspectedSources = [];
  for (const source of config.sources) {
    const sourceRoot = roots.get(source.id)!;
    inspectedSources.push({
      id: source.id,
      root: sourceRoot,
      ...(await fingerprintWithPlannedConfiguration(
        sourceRoot,
        contextPolicySource(policy, sourceRoot, source),
        { workspaceRoot: root, bytes: plannedBytes, mode: plannedMode },
        budget,
      )),
    });
  }
  const checks = [];
  for (const check of config.checks) {
    const cwd = await boundedPath(roots.get(check.source)!, check.cwd);
    if (!(await lstat(cwd)).isDirectory())
      throw new Error('Check working directory is not a directory: ' + check.id);
    if (check.result.format === 'junit' && check.result.from === 'files')
      for (const path of check.result.paths) await boundedPath(cwd, path, true);
    checks.push({
      id: check.id,
      source: check.source,
      cwd,
      command: check.command,
      sideEffects: check.sideEffects,
      readiness: 'not-checked' as const,
    });
  }
  const taskScope = await inspectWorkspaceTaskScope(root, state?.config ?? null, config, {
    validateContext: true,
  });
  const snapshot = {
    root,
    mode,
    definition: input.definition,
    definitionDigest: definitionDigest(input.definition),
    configDigest: state?.digest ?? null,
    config,
    bindings: config.sources.map((source) => ({ source: source.id, path: source.path })),
    sources: inspectedSources,
    plannedConfiguration: {
      path: 'clinx.config.json',
      digest: sha256(plannedBytes),
      bytes: plannedBytes.length,
      mode: plannedMode,
      current: state === null ? ('absent' as const) : ('present' as const),
      observation: 'planned' as const,
      selectedBySources: inspectedSources
        .filter((source) => source.plannedConfiguration)
        .map((source) => source.id),
    },
    context,
    checks,
    changes: configurationChanges(state?.config ?? null, config),
    taskScope,
  };
  return {
    state,
    input,
    next: config,
    preview: {
      ...snapshot,
      digest: sha256(canonical({ ...snapshot, reason: input.reason })),
      executed: false as const,
      readiness: 'not-checked' as const,
    },
  };
}

export async function previewWorkspaceDefinition(root: string, value: unknown) {
  return (await prepare(root, value)).preview;
}

export async function applyWorkspaceDefinition(
  root: string,
  value: unknown,
  options: { preCommitGuard?: () => Promise<void> } = {},
) {
  const { expectedPreviewDigest, ...input } = workspaceDefinitionApplySchema.parse(value);
  const before = await prepare(root, input);
  if (before.preview.digest !== expectedPreviewDigest)
    throw new Error('Workspace definition inputs changed since inspection; preview again');
  if (before.preview.mode === 'unchanged')
    return {
      path: 'clinx.config.json',
      created: false,
      unchanged: true,
      revision: null,
      definitionDigest: before.preview.definitionDigest,
      configDigest: before.state!.digest,
      executed: false as const,
      readiness: 'not-checked' as const,
    };
  return withLock(before.preview.root, async () => {
    const current = await prepare(before.preview.root, input);
    if (current.preview.digest !== expectedPreviewDigest)
      throw new Error('Workspace definition inputs changed since inspection; preview again');
    await options.preCommitGuard?.();
    let revision: string | null = null;
    if (current.state === null) {
      await writeNew(
        await boundedPath(current.preview.root, 'clinx.config.json', true),
        JSON.stringify(current.preview.config, null, 2) + '\n',
      );
    } else {
      const saved = await replaceConfiguration(current.state, current.next, input.reason, {
        definition: current.preview.definitionDigest,
      });
      revision = saved.revision;
    }
    const bytes = JSON.stringify(current.preview.config, null, 2) + '\n';
    return {
      path: 'clinx.config.json',
      created: current.state === null,
      unchanged: false,
      revision,
      definitionDigest: current.preview.definitionDigest,
      configDigest: sha256(bytes),
      executed: false as const,
      readiness: 'not-checked' as const,
    };
  });
}
