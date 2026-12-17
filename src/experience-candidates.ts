import {
  confirmCandidateGoalProducer,
  readCandidateGoalProducer,
} from './candidate-goal-producer.js';
import { mkdir, opendir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isContextExcluded, resolveContextPolicy } from './context-policy.js';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { readHostTurn } from './host-turn-records.js';
import { hostSourceBinding } from './host-sessions.js';
import {
  experienceCandidateInputSchema,
  experienceCandidateSchema,
  unique,
  type ExperienceCandidate,
  type ExperienceCandidateInput,
} from './schema.js';
import { readTask, taskPath } from './task.js';
import {
  definitionDigest,
  fingerprintSources,
  openWorkspace,
  resolveFileRef,
  taskSources,
  type Workspace,
} from './workspace.js';

const MAX_METADATA_BYTES = 256 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_INDEX_BYTES = 1024 * 1024;
const trust = 'local-registration-not-attested' as const;
const note =
  'Original integrity preserves a local declaration. Build provenance, runtime availability and business acceptance are not attested. Capture-time source fingerprints are not declared build inputs.';

export function candidateStore(task: string) {
  taskPath(task);
  return `.clinx/experience-candidates/${task}`;
}
function candidateDirectory(task: string, id: string) {
  experienceCandidateSchema.shape.id.parse(id);
  return `${candidateStore(task)}/${id}`;
}
function json(bytes: Buffer) {
  try {
    return JSON.parse(bytes.toString('utf8')) as unknown;
  } catch {
    throw new Error('Invalid candidate JSON; inspect the saved record locally');
  }
}
async function binding(workspace: Workspace, taskId: string) {
  const { task, taskDigest } = await readTask(workspace, taskId);
  const policy = await resolveContextPolicy(workspace, task);
  return {
    definitionDigest: definitionDigest(workspace, task),
    configDigest: sha256(canonical(workspace.config)),
    contextPolicyDigest: policy.digest,
    taskDigest,
    sources: (await fingerprintSources(workspace, task)).map(({ id, digest }) => ({ id, digest })),
  };
}
function previewFields(
  manifest: Pick<
    ExperienceCandidate,
    'taskId' | 'input' | 'inputDigest' | 'capturedInputs' | 'originals' | 'totalBytes' | 'work'
  >,
) {
  return {
    kind: 'candidate-preview' as const,
    taskId: manifest.taskId,
    input: manifest.input,
    inputDigest: manifest.inputDigest,
    capturedInputs: manifest.capturedInputs,
    ...(manifest.work ? { work: manifest.work } : {}),
    originals: manifest.originals,
    totalBytes: manifest.totalBytes,
    executed: false as const,
    trust,
  };
}
async function confirmedProducer(
  workspace: Workspace,
  task: string,
  reference: Extract<ExperienceCandidateInput['producer'], { kind: 'work' }>,
) {
  const work = await readHostTurn(workspace.root, task, reference.id);
  if (sha256(canonical(work.request)) !== reference.requestDigest)
    throw new Error('Candidate producer request digest mismatch');
  if (
    !work.turn ||
    work.continuationIssue ||
    (work.result && ['unknown', 'not-started'].includes(work.result.state))
  )
    throw new Error('Candidate producer has no confirmed native turn or has an unknown result');
  const current = await readTask(workspace, task);
  if (!work.request.taskDigest || work.request.taskDigest !== current.taskDigest)
    throw new Error('Candidate producer task binding is missing or changed');
  if (
    !work.request.sourceBindingDigest ||
    work.request.sourceBindingDigest !== (await hostSourceBinding(workspace.root, task))
  )
    throw new Error('Candidate producer source binding is missing or changed');
  if (
    work.request.input.source &&
    !taskSources(workspace, current.task).some((source) => source.id === work.request.input.source)
  )
    throw new Error('Candidate producer source is outside task scope');
  return {
    request: work.request,
    turn: work.turn,
    state: work.result?.state ?? ('acknowledged' as const),
  };
}
async function producer(workspace: Workspace, task: string, input: ExperienceCandidateInput) {
  if (input.producer.kind === 'external') return undefined;
  if (input.producer.kind === 'native-goal') {
    await confirmCandidateGoalProducer(workspace, task, input.producer);
    return undefined;
  }
  const work = await confirmedProducer(workspace, task, input.producer);
  return { request: work.request, turn: work.turn };
}

/** Resolve the exact local request reference for a candidate producer. The
 * native host is never contacted and no work is executed or resumed. */
export async function candidateProducer(root: string, task: string, id: string) {
  experienceCandidateSchema.shape.id.parse(id);
  const workspace = await openWorkspace(root);
  const original = await readHostTurn(workspace.root, task, id);
  const reference = {
    kind: 'work' as const,
    id,
    requestDigest: sha256(canonical(original.request)),
  };
  const confirmed = await confirmedProducer(workspace, task, reference);
  if (original.turn !== confirmed.turn)
    throw new Error('Candidate producer turn changed during inspection');
  return {
    kind: 'candidate-producer' as const,
    taskId: task,
    producer: reference,
    turn: confirmed.turn,
    state: confirmed.state,
    executed: false as const,
  };
}
async function prepareCandidate(root: string, taskId: string, value: unknown) {
  const input = experienceCandidateInputSchema.parse(value);
  if (Buffer.byteLength(canonical(input)) > MAX_METADATA_BYTES / 2)
    throw new Error('Candidate declaration exceeds the bounded metadata budget');
  const workspace = await openWorkspace(root);
  const { task } = await readTask(workspace, taskId);
  const capturedInputs = await binding(workspace, taskId);
  const policy = await resolveContextPolicy(workspace, task);
  const selected = new Set(taskSources(workspace, task).map((source) => source.id));
  for (const component of input.components)
    for (const buildInput of component.build.inputs) {
      if (!selected.has(buildInput.source))
        throw new Error('Declared build source is outside task sources');
      for (const file of buildInput.files) {
        // These are historical declarations, not reads of the current source.
        // Reject lexical escapes without requiring a historical file to exist.
        if (file.path.split(/[\\/]/).some((part) => part === '..') || file.path.includes('\\'))
          throw new Error('Declared build input path escapes its source');
      }
    }
  const work = await producer(workspace, taskId, input);
  if (input.predecessor) {
    const previous = await readCandidate(root, taskId, input.predecessor.id);
    if (previous.state !== 'available' || previous.digest !== input.predecessor.digest)
      throw new Error('Candidate predecessor is missing, changed or incomplete');
  }
  let totalBytes = 0;
  const copies: { bytes: Buffer; entry: ExperienceCandidate['originals'][number] }[] = [];
  const locations = new Set<string>();
  for (const [index, original] of input.originals.entries()) {
    if (original.source && !selected.has(original.source))
      throw new Error('Candidate original source is outside task sources');
    const location = await resolveFileRef(workspace, original);
    if (isContextExcluded(policy, location))
      throw new Error('Context policy excludes a candidate original');
    // Avoid a workspace-relative spelling bypassing a source-scoped declaration.
    if (locations.has(resolve(location))) throw new Error('Duplicate candidate original location');
    locations.add(resolve(location));
    const bytes = await readBounded(location);
    const digest = sha256(bytes);
    if (original.expectedSha256 && original.expectedSha256 !== digest)
      throw new Error('Candidate original differs from its expected SHA-256');
    totalBytes += bytes.length;
    if (!bytes.length || totalBytes > MAX_TOTAL_BYTES)
      throw new Error('Candidate originals require nonempty files with at most 16 MiB total');
    copies.push({
      bytes,
      entry: {
        id: original.id,
        path: `originals/${index}.bin`,
        original: { ...(original.source ? { source: original.source } : {}), path: original.path },
        description: original.description,
        bytes: bytes.length,
        sha256: digest,
        ...(original.expectedSha256 ? { expectedSha256: original.expectedSha256 } : {}),
      },
    });
  }
  const afterWorkspace = await openWorkspace(root);
  if (canonical(capturedInputs) !== canonical(await binding(afterWorkspace, taskId)))
    throw new Error('Candidate capture-time inputs changed during preparation');
  const afterProducer = await producer(afterWorkspace, taskId, input);
  if (canonical(work ?? null) !== canonical(afterProducer ?? null))
    throw new Error('Candidate producer changed during preparation');
  const fields = previewFields({
    taskId,
    input,
    inputDigest: sha256(canonical(input)),
    capturedInputs,
    originals: copies.map(({ entry }) => entry),
    totalBytes,
    ...(work ? { work } : {}),
  });
  return { copies, preview: { ...fields, digest: sha256(canonical(fields)), note } };
}
export async function previewCandidate(root: string, task: string, input: unknown) {
  return (await prepareCandidate(root, task, input)).preview;
}

function validateManifest(manifest: ExperienceCandidate, task: string, id: string) {
  if (manifest.id !== id || manifest.taskId !== task || manifest.input.id !== id)
    throw new Error('Candidate manifest identity mismatch');
  if (manifest.inputDigest !== sha256(canonical(manifest.input)))
    throw new Error('Candidate input digest mismatch');
  if (manifest.previewDigest !== sha256(canonical(previewFields(manifest))))
    throw new Error('Candidate preview digest mismatch');
  unique(
    manifest.originals.map((item) => item.id),
    'candidate archived original IDs',
  );
  unique(
    manifest.originals.map((item) => item.path),
    'candidate archived original paths',
  );
  unique(
    manifest.capturedInputs.sources.map((item) => item.id),
    'candidate captured sources',
  );
  if (
    manifest.originals.length !== manifest.input.originals.length ||
    manifest.totalBytes !== manifest.originals.reduce((sum, item) => sum + item.bytes, 0)
  )
    throw new Error('Candidate archived original count or byte total mismatch');
  for (const [index, original] of manifest.originals.entries()) {
    const declared = manifest.input.originals[index];
    if (
      !declared ||
      original.id !== declared.id ||
      original.path !== `originals/${index}.bin` ||
      original.description !== declared.description ||
      original.original.path !== declared.path ||
      original.original.source !== declared.source ||
      original.expectedSha256 !== declared.expectedSha256 ||
      (original.expectedSha256 && original.expectedSha256 !== original.sha256)
    )
      throw new Error('Candidate original does not match its declaration');
    if (
      original.original.source &&
      !manifest.capturedInputs.sources.some((source) => source.id === original.original.source)
    )
      throw new Error('Candidate original is outside captured sources');
  }
  for (const component of manifest.input.components)
    for (const input of component.build.inputs)
      if (!manifest.capturedInputs.sources.some((source) => source.id === input.source))
        throw new Error('Candidate build declaration is outside captured sources');
  if (manifest.input.producer.kind === 'work') {
    if (
      !manifest.work ||
      manifest.work.request.taskId !== task ||
      manifest.work.request.input.id !== manifest.input.producer.id ||
      sha256(canonical(manifest.work.request)) !== manifest.input.producer.requestDigest ||
      manifest.work.request.taskDigest !== manifest.capturedInputs.taskDigest
    )
      throw new Error('Candidate archived work attribution mismatch');
  } else if (manifest.work) throw new Error('External candidate cannot claim native work');
  return manifest;
}

export interface CandidateRead {
  kind: 'candidate';
  taskId: string;
  id: string;
  state: 'available' | 'unknown' | 'absent';
  manifest: ExperienceCandidate | null;
  digest: string | null;
  path: string;
  issues: string[];
  note: string;
}
async function readCandidateArchive(
  root: string,
  task: string,
  id: string,
  budget?: { bytes: number; originals: number; exhausted: boolean },
): Promise<CandidateRead> {
  const directory = candidateDirectory(task, id),
    path = `${directory}/manifest.json`;
  const result: CandidateRead = {
    kind: 'candidate',
    taskId: task,
    id,
    state: 'unknown',
    manifest: null,
    digest: null,
    path,
    issues: [],
    note,
  };
  try {
    await boundedPath(root, directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      result.state = 'absent';
      return result;
    }
    result.issues.push('Candidate directory is unavailable or unsafe');
    return result;
  }
  try {
    const raw = await readBounded(
      await boundedPath(root, path),
      Math.min(MAX_METADATA_BYTES, budget?.bytes ?? MAX_METADATA_BYTES),
    );
    if (budget) budget.bytes -= raw.length;
    const manifest = validateManifest(experienceCandidateSchema.parse(json(raw)), task, id);
    result.manifest = manifest;
    result.digest = sha256(raw);
    const requestBytes = await readBounded(
      await boundedPath(root, `${directory}/request.json`),
      Math.min(MAX_METADATA_BYTES, budget?.bytes ?? MAX_METADATA_BYTES),
    );
    if (budget) budget.bytes -= requestBytes.length;
    const request = experienceCandidateInputSchema.parse(json(requestBytes));
    if (canonical(request) !== canonical(manifest.input))
      throw new Error('Candidate request archive mismatch');
    if (request.producer.kind === 'native-goal') {
      const source = await readCandidateGoalProducer(root, task, request.producer);
      if (source.request.input.taskDigest !== manifest.capturedInputs.taskDigest)
        throw new Error('Native goal candidate capture binding differs');
    }
    for (const original of manifest.originals) {
      if (budget && original.bytes > budget.originals) {
        budget.exhausted = true;
        result.issues.push(
          'Index original verification budget exhausted; inspect this candidate individually',
        );
        return result;
      }
      const bytes = await readBounded(
        await boundedPath(root, `${directory}/${original.path}`),
        original.bytes,
      );
      if (budget) budget.originals -= bytes.length;
      if (bytes.length !== original.bytes || sha256(bytes) !== original.sha256)
        throw new Error(`Candidate original integrity mismatch: ${original.id}`);
    }
    result.state = 'available';
  } catch {
    // Malformed raw JSON may contain secrets. Publish only a bounded diagnostic.
    result.issues.push(
      'Candidate archive is incomplete, invalid or changed; inspect its local originals',
    );
  }
  return result;
}
export async function readCandidate(
  root: string,
  task: string,
  id: string,
): Promise<CandidateRead> {
  return readCandidateArchive(root, task, id);
}
export function artifactIdentity(manifest: ExperienceCandidate, id: string) {
  const artifact = manifest.input.artifacts.find((item) => item.id === id);
  if (!artifact) throw new Error('Unknown candidate artifact');
  if (artifact.kind === 'remote')
    return {
      kind: 'remote' as const,
      namespace: artifact.namespace,
      identity: artifact.identity,
      ...(artifact.sha256 ? { sha256: artifact.sha256 } : {}),
    };
  const original = manifest.originals.find((item) => item.id === artifact.original);
  if (!original) throw new Error('Candidate artifact original is missing');
  return { kind: 'sha256' as const, sha256: original.sha256, bytes: original.bytes };
}
export async function saveCandidate(
  root: string,
  task: string,
  value: unknown,
  guard?: { expectedPreviewDigest: string },
) {
  const input = experienceCandidateInputSchema.parse(value);
  if (guard && !/^[a-f0-9]{64}$/.test(guard.expectedPreviewDigest))
    throw new Error('Invalid candidate preview digest');
  root = await realpath(root);
  return withLock(root, async () => {
    const previous = await readCandidate(root, task, input.id);
    if (previous.state !== 'absent') {
      if (previous.state !== 'available' || !previous.manifest || !previous.digest)
        throw new Error(
          'Candidate ID has a partial or unknown archive; it will not be overwritten or replayed',
        );
      if (canonical(previous.manifest.input) !== canonical(input))
        throw new Error('Candidate ID already belongs to different content');
      if (guard && guard.expectedPreviewDigest !== previous.manifest.previewDigest)
        throw new Error('Candidate preview digest differs from the saved archive');
      return {
        saved: true as const,
        alreadySaved: true,
        id: input.id,
        digest: previous.digest,
        path: previous.path,
        manifest: previous.manifest,
      };
    }
    const { copies, preview } = await prepareCandidate(root, task, input);
    if (guard && guard.expectedPreviewDigest !== preview.digest)
      throw new Error('Candidate inputs or original bytes changed since preview');
    const manifest = experienceCandidateSchema.parse({
      version: 1,
      id: input.id,
      taskId: task,
      createdAt: new Date().toISOString(),
      trust,
      input,
      inputDigest: preview.inputDigest,
      capturedInputs: preview.capturedInputs,
      ...(preview.work ? { work: preview.work } : {}),
      originals: preview.originals,
      totalBytes: preview.totalBytes,
      previewDigest: preview.digest,
    });
    validateManifest(manifest, task, input.id);
    const bytes = `${JSON.stringify(manifest, null, 2)}\n`;
    if (Buffer.byteLength(bytes) > MAX_METADATA_BYTES)
      throw new Error('Candidate manifest exceeds the metadata budget');
    const directory = candidateDirectory(task, input.id);
    await makePrivateDir(root, candidateStore(task));
    await mkdir(await boundedPath(root, directory, true), { mode: 0o700 });
    await writeNew(
      await boundedPath(root, `${directory}/request.json`, true),
      `${JSON.stringify(input, null, 2)}\n`,
    );
    await makePrivateDir(root, `${directory}/originals`);
    for (const copy of copies)
      await writeNew(await boundedPath(root, `${directory}/${copy.entry.path}`, true), copy.bytes);
    const path = `${directory}/manifest.json`;
    await writeNew(await boundedPath(root, path, true), bytes);
    return {
      saved: true as const,
      alreadySaved: false,
      id: input.id,
      digest: sha256(bytes),
      path,
      manifest,
    };
  });
}
export async function listCandidates(root: string, task: string, options: { limit?: number } = {}) {
  const limit = options.limit ?? 32;
  if (!Number.isInteger(limit) || limit < 1 || limit > 64)
    throw new Error('Candidate index limit must be 1..64');
  const location = candidateStore(task);
  const index = {
    kind: 'candidate-index' as const,
    taskId: task,
    records: [] as CandidateRead[],
    issues: [] as { path: string; error: string }[],
    truncated: false,
    remoteState: 'not-checked' as const,
    acceptance: 'not-assessed' as const,
  };
  const budget = { bytes: MAX_INDEX_BYTES, originals: 32 * 1024 * 1024, exhausted: false };
  let count = 0;
  try {
    for await (const entry of await opendir(await boundedPath(root, location))) {
      if (count++ >= limit || budget.bytes <= 0 || budget.exhausted) {
        index.truncated = true;
        break;
      }
      try {
        experienceCandidateSchema.shape.id.parse(entry.name);
        index.records.push(await readCandidateArchive(root, task, entry.name, budget));
      } catch {
        index.issues.push({
          path: `${location}/${entry.name}`,
          error: 'Candidate entry has an invalid identity or inaccessible metadata',
        });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      index.issues.push({ path: location, error: 'Candidate index is unavailable or unsafe' });
  }
  if (budget.exhausted || budget.bytes <= 0) index.truncated = true;
  index.records.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return index;
}

/** Navigation reads only the declaration pair. Original artifacts and current
 * runtime are deliberately left to exact selection, never polled for a list. */
export async function candidateHistory(root: string, task: string) {
  const location = candidateStore(task);
  const index = {
    records: [] as {
      reference: { id: string; digest: string };
      title: string;
      createdAt: string;
      producer: { kind: 'work' | 'native-goal' } | { kind: 'external'; identity: string };
      components: string[];
      originalIntegrity: 'not-checked';
    }[],
    issues: [] as { path: string; error: string }[],
    truncated: false,
  };
  let remaining = MAX_INDEX_BYTES,
    count = 0;
  const read = async (path: string) => {
    const file = await boundedPath(root, path);
    const allowance = Math.min(MAX_METADATA_BYTES, remaining);
    // Reserve a failed read's allowance as well: a changing file must not
    // repeatedly spend the full per-file budget without charging the index.
    remaining -= allowance;
    try {
      const bytes = await readBounded(file, allowance);
      remaining += allowance - bytes.length;
      return bytes;
    } catch (error) {
      if (remaining === 0) index.truncated = true;
      throw error;
    }
  };
  try {
    for await (const entry of await opendir(await boundedPath(root, location))) {
      if (count++ >= 32 || remaining === 0) {
        index.truncated = true;
        break;
      }
      const directory = `${location}/${entry.name}`;
      try {
        experienceCandidateSchema.shape.id.parse(entry.name);
        const raw = await read(`${directory}/manifest.json`);
        const manifest = validateManifest(
          experienceCandidateSchema.parse(json(raw)),
          task,
          entry.name,
        );
        const request = experienceCandidateInputSchema.parse(
          json(await read(`${directory}/request.json`)),
        );
        if (canonical(request) !== canonical(manifest.input))
          throw new Error('Candidate request archive mismatch');
        index.records.push({
          reference: { id: entry.name, digest: sha256(raw) },
          title: request.title,
          createdAt: manifest.createdAt,
          producer:
            request.producer.kind === 'external'
              ? { kind: 'external', identity: request.producer.identity }
              : { kind: request.producer.kind },
          components: request.components.map((component) => component.title),
          originalIntegrity: 'not-checked',
        });
      } catch {
        index.issues.push({
          path: directory,
          error: 'Saved result metadata is incomplete, invalid or exceeds the navigation limit',
        });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      index.issues.push({ path: location, error: 'Saved result history is unavailable or unsafe' });
  }
  if (remaining === 0) index.truncated = true;
  index.records.sort((a, b) =>
    a.reference.id < b.reference.id ? -1 : a.reference.id > b.reference.id ? 1 : 0,
  );
  return index;
}
