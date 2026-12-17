import { realpath } from 'node:fs/promises';
import { contextPolicySource, resolveContextPolicy } from './context-policy.js';
import {
  boundedPath,
  canonical,
  compareText,
  createFingerprintBudget,
  fingerprint,
  readJson,
  sha256,
  sourceRoots,
  withLock,
  writeNew,
} from './files.js';
import {
  validateConfig,
  workspaceSetupInputSchema,
  workspaceSetupSaveSchema,
  type TaskContract,
  type Check,
  type FileRef,
  type VerificationDefinition,
} from './schema.js';
export async function openWorkspace(root: string) {
  root = await realpath(root);
  let input: unknown;
  try {
    input = await readJson(await boundedPath(root, 'clinx.config.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw new Error(
        'No clinx.config.json. The Skill works without configuration; for CLI records, first declare reviewed source inputs and checks.',
      );
    throw error;
  }
  const config = validateConfig(input);
  return {
    root,
    config,
  };
}
export type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
export function taskSources(p: Workspace, task: TaskContract) {
  return p.config.sources
    .filter((s) => !task.sources || task.sources.includes(s.id))
    .sort((a, b) => compareText(a.id, b.id));
}
export async function resolveFileRef(p: Workspace, ref: FileRef) {
  if (!ref.source) return boundedPath(p.root, ref.path);
  const source = p.config.sources.find((s) => s.id === ref.source);
  if (!source) throw new Error(`Unknown file source: ${ref.source}`);
  const roots = await sourceRoots(p.root, { ...p.config, sources: [source] });
  return boundedPath(roots.get(source.id)!, ref.path);
}
export function verificationDefinition(
  p: Workspace,
  task: TaskContract,
  checks?: Check[],
): VerificationDefinition {
  const ids = new Set((task.obligations ?? []).flatMap((o) => ('checks' in o ? o.checks : [])));
  return {
    sources: taskSources(p, task),
    checks: checks ?? p.config.checks.filter((c) => ids.has(c.id)),
  };
}
export function digestDefinition(definition: VerificationDefinition) {
  return sha256(
    canonical({
      // A checkout path is a local locator, not delivery semantics. Keep it in
      // the saved definition for diagnostics, but exclude it from identity.
      sources: [...definition.sources]
        .map(({ path: _path, ...source }) => source)
        .sort((a, b) => compareText(a.id, b.id)),
      checks: definition.checks.map(({ description: _description, ...check }) => check),
    }),
  );
}
export function definitionDigest(p: Workspace, task: TaskContract, checks?: Check[]) {
  return digestDefinition(verificationDefinition(p, task, checks));
}
export async function fingerprintSources(p: Workspace, task: TaskContract) {
  const sources = taskSources(p, task);
  const roots = await sourceRoots(p.root, { ...p.config, sources });
  const policy = await resolveContextPolicy(p, task);
  const budget = createFingerprintBudget();
  const fingerprints = [];
  // Scan sequentially so a multi-source task cannot multiply open files and memory use.
  for (const s of sources) {
    fingerprints.push({
      id: s.id,
      ...(await fingerprint(
        roots.get(s.id)!,
        contextPolicySource(policy, roots.get(s.id)!, s),
        budget,
      )),
    });
  }
  return fingerprints;
}

// Explicit first-time record setup only. Existing configuration is never replaced.
export async function workspaceConfiguration(root: string) {
  root = await realpath(root);
  try {
    const original = await readJson(await boundedPath(root, 'clinx.config.json'));
    return { root, config: validateConfig(original) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { root, config: null };
    throw error;
  }
}
async function setupPreview(root: string, value: unknown) {
  root = await realpath(root);
  const input = workspaceSetupInputSchema.parse(value);
  const config = validateConfig({ version: 1, ...input, context: [], checks: [] });
  const roots = await sourceRoots(root, config),
    budget = createFingerprintBudget(),
    sources = [];
  for (const source of config.sources)
    sources.push({
      id: source.id,
      root: roots.get(source.id)!,
      ...(await fingerprint(roots.get(source.id)!, source, budget)),
    });
  const snapshot = { root, config, sources };
  return { ...snapshot, digest: sha256(canonical(snapshot)), executed: false as const };
}
export async function previewWorkspaceSetup(root: string, value: unknown) {
  if ((await workspaceConfiguration(root)).config !== null)
    throw new Error('Workspace configuration already exists; inspect it without replacing it');
  return setupPreview(root, value);
}
export async function createWorkspaceConfiguration(root: string, value: unknown) {
  const input = workspaceSetupSaveSchema.parse(value);
  root = await realpath(root);
  const wanted = validateConfig({ version: 1, ...input.setup, context: [], checks: [] });
  const existing = async () => {
    const state = await workspaceConfiguration(root);
    if (state.config === null) return null;
    if (canonical(state.config) !== canonical(wanted))
      throw new Error(
        'Workspace configuration already exists with different content; it was preserved',
      );
    return { path: 'clinx.config.json', alreadyConfigured: true };
  };
  const prior = await existing();
  if (prior) return prior;
  const before = await setupPreview(root, input.setup);
  if (before.digest !== input.expectedDigest)
    throw new Error('Workspace setup inputs changed since inspection; preview again');
  return withLock(before.root, async () => {
    const concurrent = await existing();
    if (concurrent) return concurrent;
    const current = await setupPreview(before.root, input.setup);
    if (current.digest !== input.expectedDigest)
      throw new Error('Workspace setup inputs changed since inspection; preview again');
    await writeNew(
      await boundedPath(before.root, 'clinx.config.json', true),
      JSON.stringify(current.config, null, 2) + '\n',
    );
    return { path: 'clinx.config.json', alreadyConfigured: false };
  });
}
