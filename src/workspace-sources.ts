import { lstat } from 'node:fs/promises';
import {
  boundedPath,
  canonical,
  compareText,
  fingerprint,
  sha256,
  sourceRoots,
  withLock,
} from './files.js';
import { currentConfiguration, replaceConfiguration } from './workspace-config.js';
import { inspectWorkspaceTaskScope } from './workspace-task-scope.js';
import {
  sourceLocationInputSchema,
  sourceLocationSaveSchema,
  sourceRegistrationInputSchema,
  sourceRegistrationSaveSchema,
  validateConfig,
  type Source,
} from './schema.js';

export async function sourceLocationCatalog(root: string) {
  const state = await currentConfiguration(root);
  return { sources: state.config.sources, configDigest: state.digest, executed: false };
}
async function inspectSource(
  state: Awaited<ReturnType<typeof currentConfiguration>>,
  source: Source,
  manifest: Map<string, string>,
) {
  const roots = await sourceRoots(state.root, { ...state.config, sources: [source] });
  const root = roots.get(source.id)!;
  return { root, ...(await fingerprint(root, source, undefined, manifest)), issue: null };
}
async function prepare(root: string, value: unknown) {
  const input = sourceLocationInputSchema.parse(value),
    state = await currentConfiguration(root);
  if (state.digest !== input.expectedConfigDigest)
    throw new Error('Workspace configuration changed since inspection; reload before saving');
  const index = state.config.sources.findIndex((source) => source.id === input.source);
  if (index < 0) throw new Error('Select an existing source ID');
  const previous = state.config.sources[index]!;
  const source = { ...previous, path: input.path };
  const sources = [...(state.original.sources as Record<string, unknown>[])];
  sources[index] = { ...sources[index], path: input.path };
  const next = { ...state.original, sources };
  validateConfig(next);
  const beforeEntries = new Map<string, string>(),
    afterEntries = new Map<string, string>();
  const after = await inspectSource(state, source, afterEntries);
  let before: {
    root: string | null;
    digest: string | null;
    files: number | null;
    issue: string | null;
  };
  try {
    before = await inspectSource(state, previous, beforeEntries);
  } catch (error) {
    before = { root: null, digest: null, files: null, issue: String(error) };
  }
  // Resolve other locators to reject aliases, without reading their source files.
  // Missing unrelated sources remain explicit gaps rather than blocking a repair.
  const peers = [];
  for (const peer of state.config.sources.filter((candidate) => candidate.id !== source.id)) {
    let resolved: string | null = null,
      issue: string | null = null;
    try {
      resolved = (await sourceRoots(state.root, { ...state.config, sources: [peer] })).get(
        peer.id,
      )!;
    } catch (error) {
      issue = String(error);
    }
    if (resolved === after.root) throw new Error('Sources must not alias the same directory');
    peers.push({ id: peer.id, root: resolved, issue });
  }
  const checks = [];
  for (const check of state.config.checks.filter((check) => check.source === source.id)) {
    let cwd: string | null = null,
      issue: string | null = null;
    try {
      cwd = await boundedPath(after.root, check.cwd);
      if (!(await lstat(cwd)).isDirectory())
        throw new Error('Check working directory is not a directory');
    } catch (error) {
      issue = String(error);
    }
    checks.push({ id: check.id, relativeCwd: check.cwd, cwd, issue });
  }
  const differences =
    before.digest === null
      ? null
      : {
          total: 0,
          listed: [] as { path: string; change: string; kind: string }[],
          truncated: false,
        };
  if (differences) {
    for (const path of [...new Set([...beforeEntries.keys(), ...afterEntries.keys()])].sort(
      compareText,
    )) {
      if (beforeEntries.get(path) === afterEntries.get(path)) continue;
      differences.total++;
      if (differences.listed.length < 50)
        differences.listed.push({
          path,
          change: !beforeEntries.has(path)
            ? 'added'
            : !afterEntries.has(path)
              ? 'removed'
              : 'modified',
          kind: path.endsWith('/') ? 'directory' : 'file',
        });
    }
    differences.truncated = differences.total > differences.listed.length;
  }
  const snapshot = { input, previous, before, source, after, peers, checks, differences };
  return {
    state,
    next,
    input,
    preview: {
      ...snapshot,
      digest: sha256(canonical(snapshot)),
      comparison:
        before.digest === null
          ? 'unavailable'
          : before.digest === after.digest
            ? 'matches'
            : 'changed',
      executed: false,
      readiness: 'not-checked',
    },
  };
}
export async function previewSourceLocation(root: string, value: unknown) {
  return (await prepare(root, value)).preview;
}
export class SourceLocationNotRecorded extends Error {
  constructor(
    message: string,
    public readonly input: ReturnType<typeof sourceLocationSaveSchema.parse>,
  ) {
    super(message);
  }
}
export async function saveSourceLocation(root: string, value: unknown) {
  const savedInput = sourceLocationSaveSchema.parse(value);
  const { expectedPreviewDigest, ...input } = savedInput;
  const prepareConfirmed = async (directory: string) => {
    try {
      const prepared = await prepare(directory, input);
      if (prepared.preview.digest !== expectedPreviewDigest)
        throw new Error('Source location or inputs changed since inspection; preview again');
      return prepared;
    } catch (error) {
      throw new SourceLocationNotRecorded(
        error instanceof Error ? error.message : 'Source location preview could not be confirmed',
        savedInput,
      );
    }
  };
  const before = await prepareConfirmed(root);
  return withLock(before.state.root, async () => {
    const { state, next, preview } = await prepareConfirmed(before.state.root);
    if (preview.previous.path === input.path)
      return { source: input.source, path: 'clinx.config.json', unchanged: true, revision: null };
    // Once publication starts, failures remain unknown even if the response is a 4xx.
    return {
      source: input.source,
      ...(await replaceConfiguration(state, next, input.reason, { source: input.source })),
    };
  });
}

export class SourceRegistrationNotRecorded extends Error {
  constructor(
    message: string,
    public readonly input: ReturnType<typeof sourceRegistrationSaveSchema.parse>,
  ) {
    super(message);
  }
}

async function prepareRegistration(root: string, value: unknown, expectedPreviewDigest?: string) {
  const input = sourceRegistrationInputSchema.parse(value);
  const state = await currentConfiguration(root);
  if (state.digest !== input.expectedConfigDigest) {
    const message = 'Workspace configuration changed since inspection; reload before saving';
    if (
      expectedPreviewDigest !== undefined &&
      !state.config.sources.some((source) => source.id === input.source.id)
    )
      throw new SourceRegistrationNotRecorded(message, { ...input, expectedPreviewDigest });
    throw new Error(message);
  }
  if (state.config.sources.some((source) => source.id === input.source.id))
    throw new Error('Source ID already exists; inspect it instead of registering it again');
  const next = {
    ...state.original,
    sources: [...(state.original.sources as unknown[]), input.source],
  };
  const config = validateConfig(next);
  const after = await inspectSource(state, input.source, new Map());
  const peers = [];
  for (const peer of state.config.sources) {
    let resolved: string | null = null,
      issue: string | null = null;
    try {
      resolved = (await sourceRoots(state.root, { ...state.config, sources: [peer] })).get(
        peer.id,
      )!;
    } catch (error) {
      issue = String(error);
    }
    if (resolved === after.root)
      throw new Error('Sources must not alias the same directory; reuse the existing source ID');
    peers.push({ id: peer.id, root: resolved, issue });
  }
  const taskScope = await inspectWorkspaceTaskScope(state.root, state.config, config);
  const snapshot = { input, source: input.source, after, peers, taskScope };
  const preview = {
    ...snapshot,
    digest: sha256(canonical(snapshot)),
    executed: false,
    readiness: 'not-checked',
  };
  if (expectedPreviewDigest !== undefined && preview.digest !== expectedPreviewDigest)
    throw new SourceRegistrationNotRecorded(
      'Source directory or inputs changed since inspection; preview again',
      { ...input, expectedPreviewDigest },
    );
  return { state, next, input, preview };
}

export async function previewSourceRegistration(root: string, value: unknown) {
  return (await prepareRegistration(root, value)).preview;
}

export async function saveSourceRegistration(root: string, value: unknown) {
  const { expectedPreviewDigest, ...input } = sourceRegistrationSaveSchema.parse(value);
  const before = await prepareRegistration(root, input, expectedPreviewDigest);
  return withLock(before.state.root, async () => {
    const { state, next } = await prepareRegistration(
      before.state.root,
      input,
      expectedPreviewDigest,
    );
    // Publication failures remain uncertain, even when the HTTP response is a 4xx.
    return {
      source: input.source.id,
      ...(await replaceConfiguration(state, next, input.reason, { source: input.source.id })),
    };
  });
}
