import { randomUUID } from 'node:crypto';
import { mkdir, opendir, realpath } from 'node:fs/promises';
import { extname } from 'node:path';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  readJson,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { evidenceStore, validateEvidenceRecord } from './evidence-store.js';
import { validateOperationReference } from './operation-reference.js';
import {
  openWorkspace,
  fingerprintSources,
  definitionDigest,
  resolveFileRef,
  taskSources,
  type Workspace,
} from './workspace.js';
import { readTask } from './task.js';
import {
  evidenceInputSchema,
  evidenceSchema,
  unique,
  type Evidence,
  type EvidenceBindingChange,
} from './schema.js';

const maxTotalBytes = 16 * 1024 * 1024;
const note =
  'Attachments retain an observer assertion, not a verified verdict or authority. Local bindings describe capture-time inputs, not necessarily the observed deployment. Remote state and target revision are not verified; review all relevant pass/fail/inconclusive observations alongside verify.';
export async function evidenceBinding(p: Workspace, id: string) {
  const { task, taskDigest } = await readTask(p, id);
  return {
    definitionDigest: definitionDigest(p, task),
    taskDigest,
    sources: (await fingerprintSources(p, task)).map(({ id, digest }) => ({ id, digest })),
  };
}

async function prepareEvidence(p: Workspace, id: string, value: unknown) {
  const input = evidenceInputSchema.parse(value);
  unique(input.obligations, 'evidence obligation IDs');
  unique(
    input.artifacts.map((a) => JSON.stringify([a.source ?? null, a.path])),
    'evidence artifact references',
  );
  if (Date.parse(input.observedAt) > Date.now()) throw new Error('Observation is in the future');
  if (input.operation) await validateOperationReference(p.root, id, input.operation);
  const { task, taskDigest } = await readTask(p, id);
  if (!task.obligations?.length)
    throw new Error(
      'Task has no verification plan. Evidence attachments must reference declared obligations; use task revise to add a plan before attaching evidence.',
    );
  for (const obligation of input.obligations)
    if (!task.obligations.some((o) => o.id === obligation))
      throw new Error(`Unknown evidence obligation: ${obligation}`);
  if (input.scenario) {
    const scenario = task.scenarios?.find((s) => s.id === input.scenario);
    if (!scenario) throw new Error(`Unknown evidence scenario: ${input.scenario}`);
    for (const obligation of input.obligations)
      if (!scenario.obligations.includes(obligation))
        throw new Error(
          `Evidence obligation ${obligation} is not mapped to scenario ${input.scenario}`,
        );
  }
  const capturedInputs = await evidenceBinding(p, id);
  if (capturedInputs.taskDigest !== taskDigest)
    throw new Error('Inputs changed during evidence capture; inspect and retry');
  let total = 0;
  const copies = [];
  for (const [index, artifact] of input.artifacts.entries()) {
    if (artifact.source && !taskSources(p, task).some((s) => s.id === artifact.source))
      throw new Error(`Evidence source outside task sources: ${artifact.source}`);
    const bytes = await readBounded(await resolveFileRef(p, artifact));
    const artifactDigest = sha256(bytes);
    if (artifact.expectedSha256 && artifact.expectedSha256 !== artifactDigest)
      throw new Error(`Evidence artifact ${index + 1} differs from the reviewed SHA-256`);
    total += bytes.length;
    if (bytes.length === 0 || total > maxTotalBytes)
      throw new Error('Evidence requires nonempty artifacts with at most 16 MiB total');
    const extension = extname(artifact.path);
    copies.push({
      bytes,
      entry: {
        path: `artifacts/${index}${/^\.[a-zA-Z0-9]{1,12}$/.test(extension) ? extension : '.bin'}`,
        original: { ...(artifact.source ? { source: artifact.source } : {}), path: artifact.path },
        description: artifact.description,
        bytes: bytes.length,
        sha256: artifactDigest,
        ...(artifact.expectedSha256 ? { expectedSha256: artifact.expectedSha256 } : {}),
      },
    });
  }
  if (
    canonical(capturedInputs) !== canonical(await evidenceBinding(await openWorkspace(p.root), id))
  )
    throw new Error('Inputs changed during evidence capture; inspect and retry');
  if (input.operation) await validateOperationReference(p.root, id, input.operation);
  const { artifacts: _paths, ...observation } = input;
  const preview = {
    taskId: id,
    capturedInputs,
    observation,
    artifacts: copies.map((c) => c.entry),
    totalBytes: total,
  };
  return { copies, preview: { ...preview, digest: sha256(canonical(preview)), executed: false } };
}

export async function previewEvidence(p: Workspace, id: string, value: unknown) {
  return (await prepareEvidence(p, id, value)).preview;
}

export async function addEvidence(
  p: Workspace,
  id: string,
  value: unknown,
  guard?: { recordId: string; expectedPreviewDigest: string },
) {
  if (guard) {
    evidenceSchema.shape.id.parse(guard.recordId);
    if (!/^[a-f0-9-]{36}$/.test(guard.recordId))
      throw new Error('Use a lowercase observation UUID');
    if (!/^[a-f0-9]{64}$/.test(guard.expectedPreviewDigest))
      throw new Error('Invalid evidence preview digest');
  }
  return withLock(p.root, async () => {
    const current = await openWorkspace(p.root);
    const { copies, preview } = await prepareEvidence(current, id, value);
    if (guard && guard.expectedPreviewDigest !== preview.digest)
      throw new Error(
        'Observation inputs or artifact bytes changed since preview; inspect and preview again',
      );
    const record = evidenceSchema.parse({
      version: 2,
      id: guard?.recordId ?? randomUUID(),
      taskId: id,
      createdAt: new Date().toISOString(),
      trust: 'local-attachment-not-attested',
      capturedInputs: preview.capturedInputs,
      observation: preview.observation,
      artifacts: preview.artifacts,
    });
    const directory = `${evidenceStore(id)}/${record.id}`;
    await makePrivateDir(current.root, evidenceStore(id));
    // Reserve a new identity exclusively. An interrupted archive is retained,
    // never completed by blindly retrying a possibly different observation.
    try {
      await mkdir(await boundedPath(current.root, directory, true), { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST')
        throw new Error(
          'Observation ID already exists; inspect the saved archive before continuing',
        );
      throw error;
    }
    await makePrivateDir(current.root, `${directory}/artifacts`);
    for (const copy of copies)
      await writeNew(
        await boundedPath(current.root, `${directory}/${copy.entry.path}`, true),
        copy.bytes,
      );
    const path = `${directory}/record.json`;
    // Publish metadata last. An interrupted capture is an invalid record, never success.
    const recordBytes = `${JSON.stringify(record, null, 2)}\n`;
    await writeNew(await boundedPath(current.root, path, true), recordBytes);
    // Consumers pin the exact published metadata, not a normalized JSON digest.
    return { path, record, recordSha256: sha256(recordBytes), note };
  });
}

interface ListedEvidence {
  path: string;
  record: Evidence | null;
  integrity: 'intact' | 'invalid' | 'not-checked';
  localBinding: 'matches' | 'changed' | 'unknown';
  bindingChanges: EvidenceBindingChange[] | null;
  remoteState: 'not-checked';
  reasons: string[];
}

function bindingChanges(
  captured: Evidence['capturedInputs'],
  current: Evidence['capturedInputs'],
): EvidenceBindingChange[] {
  const changes: EvidenceBindingChange[] = [];
  if (captured.definitionDigest !== current.definitionDigest)
    changes.push({
      kind: 'definition',
      captured: captured.definitionDigest,
      current: current.definitionDigest,
    });
  if (captured.taskDigest !== current.taskDigest)
    changes.push({ kind: 'task', captured: captured.taskDigest, current: current.taskDigest });
  const before = new Map(captured.sources.map((s) => [s.id, s.digest]));
  const after = new Map(current.sources.map((s) => [s.id, s.digest]));
  for (const source of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const oldDigest = before.get(source) ?? null;
    const newDigest = after.get(source) ?? null;
    if (oldDigest !== newDigest)
      changes.push({ kind: 'source', source, captured: oldDigest, current: newDigest });
  }
  const beforeIds = [...before.keys()],
    afterIds = [...after.keys()];
  if (
    canonical([...beforeIds].sort()) === canonical([...afterIds].sort()) &&
    canonical(beforeIds) !== canonical(afterIds)
  )
    changes.push({ kind: 'source-order', captured: beforeIds, current: afterIds });
  return changes;
}

function bindingChangeReason(change: EvidenceBindingChange): string {
  if (change.kind === 'definition')
    return 'Source selection or check definitions changed since capture';
  if (change.kind === 'task') return 'Task contract or referenced context changed since capture';
  if (change.kind === 'source-order')
    return 'Captured source order differs from current source order';
  return change.captured === null
    ? `Source added to local binding: ${change.source}`
    : change.current === null
      ? `Source removed from local binding: ${change.source}`
      : `Declared source fingerprint changed: ${change.source}`;
}

export async function listEvidence(root: string, id: string, recordId?: string) {
  root = await realpath(root);
  // Archive integrity does not depend on today's configuration or task contract.
  const location = evidenceStore(id);
  const names: string[] = [];
  try {
    if (recordId !== undefined) names.push(evidenceSchema.shape.id.parse(recordId));
    else {
      const directory = await opendir(await boundedPath(root, location));
      for await (const entry of directory) {
        if (names.length === 1024)
          throw new Error('More than 1024 evidence records; select a saved UUID with --record');
        names.push(entry.name);
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { taskId: id, records: [], note };
    throw error;
  }
  let current: Evidence['capturedInputs'] | undefined;
  let bindingError: string | undefined;
  try {
    current = await evidenceBinding(await openWorkspace(root), id);
  } catch (error) {
    bindingError = String(error);
  }
  const records: ListedEvidence[] = [];
  let remainingBytes = 128 * 1024 * 1024;
  for (const name of names.sort()) {
    const entry: ListedEvidence = {
      path: `${location}/${name}/record.json`,
      record: null,
      integrity: 'invalid',
      localBinding: 'unknown',
      bindingChanges: null,
      remoteState: 'not-checked',
      reasons: [],
    };
    try {
      if (!/^[a-f0-9-]{36}$/.test(name)) throw new Error('Unexpected evidence directory identity');
      const directory = await boundedPath(root, `${location}/${name}`);
      const record = evidenceSchema.parse(
        await readJson(await boundedPath(directory, 'record.json')),
      );
      validateEvidenceRecord(record, id, name);
      // Preserve valid metadata even when an artifact is missing, changed or beyond
      // the aggregate listing budget. Integrity is a separate assessment.
      entry.record = record;
      let total = 0;
      for (const artifact of record.artifacts) {
        if (artifact.bytes > remainingBytes) {
          entry.integrity = 'not-checked';
          throw new Error('Listing byte budget exhausted; inspect this saved UUID with --record');
        }
        const bytes = await readBounded(
          await boundedPath(directory, artifact.path),
          artifact.bytes,
        );
        remainingBytes -= bytes.length;
        total += bytes.length;
        if (
          bytes.length !== artifact.bytes ||
          sha256(bytes) !== artifact.sha256 ||
          total > maxTotalBytes
        )
          throw new Error(`Artifact integrity mismatch: ${artifact.path}`);
      }
      entry.integrity = 'intact';
    } catch (error) {
      entry.reasons.push(String(error));
    }
    records.push(entry);
  }
  // Artifact reads may outlive the initial input capture. Compare both endpoints
  // before projecting applicability; a later snapshot must not replace the basis
  // used at entry. This is a bounded consistency check, not a filesystem lock.
  if (current) {
    try {
      const after = await evidenceBinding(await openWorkspace(root), id);
      if (canonical(current) !== canonical(after)) {
        current = undefined;
        bindingError = 'Local inputs changed during observation inspection; inspect again';
      }
    } catch (error) {
      current = undefined;
      bindingError = `Cannot recheck local inputs during observation inspection: ${String(error)}`;
    }
  }
  for (const entry of records) {
    if (!entry.record) continue;
    if (current) {
      entry.bindingChanges = bindingChanges(entry.record.capturedInputs, current);
      entry.localBinding = entry.bindingChanges.length ? 'changed' : 'matches';
      entry.reasons.push(...entry.bindingChanges.map(bindingChangeReason));
    } else entry.reasons.push(`Cannot establish current local inputs: ${bindingError}`);
  }
  return { taskId: id, records, note };
}
