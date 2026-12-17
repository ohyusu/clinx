import { lstat, mkdir, opendir, realpath } from 'node:fs/promises';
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
import { artifactIdentity, readCandidate } from './experience-candidates.js';
import {
  candidateHttpCaptureSchema,
  candidateObservationInputSchema,
  candidateObservationSchema,
  type CandidateHttpCapture,
  type CandidateObservation,
  type CandidateObservationInput,
  type ExperienceCandidate,
} from './schema.js';
import { readTask } from './task.js';
import {
  definitionDigest,
  fingerprintSources,
  openWorkspace,
  resolveFileRef,
  taskSources,
} from './workspace.js';

type Relation = 'recorded-match' | 'mismatch' | 'unknown';
type Freshness = 'within-window' | 'expired' | 'unknown';
type Selector = CandidateObservationInput['routing']['before'];
type Sequence = Pick<CandidateObservationInput['routing'], 'before' | 'after' | 'consumer'>;
type ComponentView = {
  id: string;
  relation: Relation;
  historicalRelation: Relation;
  freshness: Freshness;
  coverage: 'captured-bytes' | 'reported-identity' | 'mixed' | 'incomplete';
  issues: string[];
};
type Derived = {
  relation: Relation;
  historicalRelation: Relation;
  freshness: Freshness;
  observedAt?: string;
  expiresAt?: string;
  components: ComponentView[];
  issues: string[];
};
export type CandidateObservationView = Derived & {
  kind: 'candidate-observation';
  taskId: string;
  id: string;
  state: 'available' | 'unknown' | 'absent';
  digest: string | null;
  reference: { id: string; digest: string } | null;
  manifest: CandidateObservation | null;
  path: string;
};

const trust = 'local-capture-not-attested' as const;
const maxCaptureBytes = 8 * 1024 * 1024;
const maxMetadataBytes = 256 * 1024;
const maxWindowMs = 300_000;
const note =
  'Relationships compare archived capture records only. The observer and runtime identity are not authenticated; current remote state, protocol compatibility and business acceptance are not evaluated.';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const location = (task: string, id?: string) => {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(task))
    throw new Error('Invalid candidate observation task identity');
  if (id !== undefined && !uuid.test(id)) throw new Error('Invalid candidate observation identity');
  return `.clinx/candidate-observations/${task}${id ? `/${id}` : ''}`;
};
const unknown = (issues: string[] = []): Derived => ({
  relation: 'unknown',
  historicalRelation: 'unknown',
  freshness: 'unknown',
  components: [],
  issues,
});

function parseCapture(bytes: Buffer, latest: number): CandidateHttpCapture {
  const capture = candidateHttpCaptureSchema.parse(JSON.parse(bytes.toString('utf8')));
  let previousFinish = 0;
  for (const record of capture.records) {
    const body = Buffer.from(record.body, 'base64');
    if (body.length > 2 * 1024 * 1024 || body.toString('base64') !== record.body)
      throw new Error('Capture body must be canonical base64 within 2 MiB');
    if (sha256(body) !== record.sha256)
      throw new Error('Capture body SHA-256 does not match bytes');
    const started = Date.parse(record.startedAt),
      finished = Date.parse(record.finishedAt);
    if (started > finished || started < previousFinish || finished > latest)
      throw new Error('Capture times are future, overlapping or out of sequence');
    previousFinish = finished;
  }
  if (capture.records.length) {
    const start = Date.parse(capture.records[0]!.startedAt);
    if (previousFinish - start > maxWindowMs) throw new Error('Capture window exceeds 300 seconds');
  }
  return capture;
}

function extracted(capture: CandidateHttpCapture, selector: Selector): string {
  const record = capture.records[selector.record];
  if (!record || record.status !== 200)
    throw new Error('A required capture response is missing or did not return 200');
  let value: unknown;
  if (selector.kind === 'header') value = record.headers[selector.name];
  else {
    if (/~(?![01])/u.test(selector.pointer)) throw new Error('Invalid JSON pointer escape');
    value = JSON.parse(Buffer.from(record.body, 'base64').toString('utf8')) as unknown;
    for (const part of selector.pointer === '' ? [] : selector.pointer.slice(1).split('/')) {
      const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
      if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key))
        throw new Error('A required captured identity field is absent');
      value = (value as Record<string, unknown>)[key];
    }
  }
  if (typeof value !== 'string' || !value.trim() || value.length > 512 || /[\r\n\0]/.test(value))
    throw new Error('A required captured identity is not a bounded nonempty string');
  return value;
}

function sequence(capture: CandidateHttpCapture, value: Sequence): string {
  if (!(value.before.record < value.consumer.record && value.consumer.record < value.after.record))
    throw new Error('Runtime identity requires distinct before, consumer and after responses');
  const before = capture.records[value.before.record],
    after = capture.records[value.after.record];
  if (!before || !after || new URL(before.url).href !== new URL(after.url).href)
    throw new Error('Before and after identities must observe the same recorded endpoint');
  const expected = extracted(capture, value.before);
  if (
    extracted(capture, value.after) !== expected ||
    extracted(capture, value.consumer) !== expected
  )
    throw new Error('Runtime or routing identity changed during capture');
  return expected;
}

function referencedRecords(input: CandidateObservationInput): Set<number> {
  const indices = new Set<number>();
  const add = (value: Sequence) => {
    indices.add(value.before.record);
    indices.add(value.after.record);
    indices.add(value.consumer.record);
  };
  add(input.routing);
  for (const component of input.components) {
    add(component.instance);
    for (const artifact of component.artifacts) {
      if (artifact.kind === 'body') indices.add(artifact.record);
      else add(artifact);
    }
  }
  return indices;
}

function validateReferences(input: CandidateObservationInput, candidate: ExperienceCandidate) {
  const entry = candidate.input.entries.find((value) => value.id === input.entry);
  if (!entry || entry.kind === 'device')
    throw new Error('This observation protocol requires a declared HTTP entry');
  if (new Set(input.components.map((value) => value.id)).size !== input.components.length)
    throw new Error('Duplicate observed component');
  for (const observed of input.components) {
    const component = candidate.input.components.find((value) => value.id === observed.id);
    if (!component || !entry.components.includes(observed.id))
      throw new Error('Observed component is outside the declared candidate entry');
    const ids = observed.artifacts.map((value) => value.artifact);
    if (new Set(ids).size !== ids.length || ids.some((id) => !component.artifacts.includes(id)))
      throw new Error('Observation contains duplicate or unrelated candidate artifacts');
  }
  return entry;
}

function derive(
  input: CandidateObservationInput,
  candidate: ExperienceCandidate,
  capture: CandidateHttpCapture,
  now = Date.now(),
): Derived {
  const entry = validateReferences(input, candidate);
  // The earliest required routing boundary starts the finite observation
  // window. Unrelated later responses cannot renew old component evidence.
  const observedAt = capture.records[input.routing.before.record]?.startedAt;
  const expiry =
    observedAt === undefined ? undefined : Date.parse(observedAt) + input.maxAgeSeconds * 1000;
  const freshness: Freshness =
    expiry === undefined || Date.parse(observedAt!) > now
      ? 'unknown'
      : now > expiry
        ? 'expired'
        : 'within-window';
  const issues: string[] = [];
  let routingIssue: string | undefined;
  try {
    const expected = sequence(capture, input.routing);
    const consumer = capture.records[input.routing.consumer.record]!;
    if (new URL(consumer.url).href !== new URL(entry.url).href)
      throw new Error('Captured consumer URL does not equal the declared entry');
    const mapping = new Map<number, Selector>();
    for (const selector of input.routing.records) {
      if (mapping.has(selector.record)) throw new Error('Duplicate routing record selector');
      mapping.set(selector.record, selector);
    }
    const origin = new URL(entry.url).origin;
    for (const index of referencedRecords(input)) {
      const record = capture.records[index],
        selector = mapping.get(index);
      if (
        !record ||
        !selector ||
        index < input.routing.before.record ||
        index > input.routing.after.record
      )
        throw new Error('Routing capture does not cover every required component response');
      if (new URL(record.url).origin !== origin || extracted(capture, selector) !== expected)
        throw new Error('A component response does not share the captured entry routing identity');
    }
  } catch (error) {
    routingIssue = String(error);
    issues.push(routingIssue);
  }
  const components = entry.components.map((id): ComponentView => {
    const component = candidate.input.components.find((value) => value.id === id)!;
    const observed = input.components.find((value) => value.id === id);
    const componentIssues: string[] = [];
    const modes = new Set<'captured-bytes' | 'reported-identity'>();
    let relation: Relation = 'recorded-match';
    if (routingIssue) {
      relation = 'unknown';
      componentIssues.push(routingIssue);
    }
    if (!observed) {
      relation = 'unknown';
      componentIssues.push('No runtime capture covers this entry component');
    } else {
      try {
        sequence(capture, observed.instance);
      } catch (error) {
        relation = 'unknown';
        componentIssues.push(String(error));
      }
      for (const artifactId of component.artifacts) {
        const evidence = observed.artifacts.find((value) => value.artifact === artifactId);
        try {
          if (!evidence) throw new Error(`No capture covers candidate artifact ${artifactId}`);
          const identity = artifactIdentity(candidate, artifactId);
          let matches: boolean;
          if (evidence.kind === 'body') {
            const record = capture.records[evidence.record];
            if (
              !record ||
              record.status !== 200 ||
              evidence.record <= observed.instance.before.record ||
              evidence.record >= observed.instance.after.record
            )
              throw new Error(
                `Artifact ${artifactId} lacks a successful consumer response within the capture window`,
              );
            if (!identity.sha256)
              throw new Error(`Artifact ${artifactId} has no expected byte digest`);
            matches = record.sha256 === identity.sha256;
            modes.add('captured-bytes');
          } else {
            if (identity.kind !== 'remote')
              throw new Error(
                `Local artifact ${artifactId} requires captured bytes, not a reported identity`,
              );
            if (
              evidence.before.record < observed.instance.before.record ||
              evidence.after.record > observed.instance.after.record
            )
              throw new Error(`Artifact ${artifactId} falls outside its component instance window`);
            matches = sequence(capture, evidence) === identity.identity;
            modes.add('reported-identity');
          }
          if (!matches) {
            if (relation !== 'unknown') relation = 'mismatch';
            componentIssues.push(`Captured artifact differs from candidate artifact ${artifactId}`);
          }
        } catch (error) {
          relation = 'unknown';
          componentIssues.push(String(error));
        }
      }
    }
    return {
      id,
      relation: freshness === 'within-window' ? relation : 'unknown',
      historicalRelation: relation,
      freshness,
      coverage:
        relation === 'unknown'
          ? 'incomplete'
          : modes.size > 1
            ? 'mixed'
            : ([...modes][0] ?? 'incomplete'),
      issues: componentIssues,
    };
  });
  const historicalRelation: Relation = components.some(
    (value) => value.historicalRelation === 'mismatch',
  )
    ? 'mismatch'
    : components.every((value) => value.historicalRelation === 'recorded-match')
      ? 'recorded-match'
      : 'unknown';
  if (freshness === 'expired')
    issues.push('The captured observation window has expired; current version is unknown');
  return {
    relation: freshness === 'within-window' ? historicalRelation : 'unknown',
    historicalRelation,
    freshness,
    ...(observedAt ? { observedAt } : {}),
    ...(expiry === undefined ? {} : { expiresAt: new Date(expiry).toISOString() }),
    components,
    issues,
  };
}

// Reuse the archived observation's exact selectors and the candidate's artifact
// identities. A fresh capture is evidence only for this check window; the
// historical observation identifies the instance, but cannot renew itself.
export function assessCandidateCheckCapture(
  observation: CandidateObservation,
  candidate: ExperienceCandidate,
  originalBytes: Buffer,
  bytes: Buffer,
  startedAt: string,
  finishedAt: string,
): { relation: Relation; reason: string } {
  try {
    if (sha256(originalBytes) !== observation.capture.sha256)
      throw new Error('Selected observation capture changed');
    const start = Date.parse(startedAt),
      finish = Date.parse(finishedAt);
    if (!Number.isFinite(start) || !Number.isFinite(finish) || start > finish)
      throw new Error('Invalid verification capture window');
    const original = parseCapture(originalBytes, Date.parse(observation.createdAt));
    const capture = parseCapture(bytes, finish);
    if (
      !capture.records.length ||
      capture.records.some((record) => Date.parse(record.startedAt) < start)
    )
      throw new Error('Capture must belong to this verification run, not a previous observation');
    const input = observation.input;
    const current = derive(input, candidate, capture, finish);
    if (current.relation !== 'recorded-match')
      return {
        relation: current.historicalRelation === 'mismatch' ? 'mismatch' : 'unknown',
        reason:
          'Fresh capture does not establish the selected candidate: ' +
          [...current.issues, ...current.components.flatMap((component) => component.issues)]
            .join('; ')
            .slice(0, 2048),
      };
    // An old mismatching observation must not acquire a passing result for a
    // repaired runtime, even when a provider reuses the same instance label.
    if (
      derive(input, candidate, original, Date.parse(observation.createdAt)).historicalRelation !==
      'recorded-match'
    )
      return {
        relation: 'mismatch',
        reason:
          'The selected original observation did not match the candidate; select a new observation.',
      };
    if (
      sequence(original, input.routing) !== sequence(capture, input.routing) ||
      input.components.some(
        (component) =>
          sequence(original, component.instance) !== sequence(capture, component.instance),
      )
    )
      return {
        relation: 'mismatch',
        reason: 'Fresh capture belongs to another runtime instance; select its own observation.',
      };
    return {
      relation: 'recorded-match',
      reason:
        'Fresh capture matches the archived candidate and selected instance; local capture is not attestation.',
    };
  } catch (error) {
    return { relation: 'unknown', reason: String(error).slice(0, 2048) };
  }
}

async function binding(root: string, taskId: string) {
  const workspace = await openWorkspace(root);
  const { task, taskDigest } = await readTask(workspace, taskId);
  const policy = await resolveContextPolicy(workspace, task);
  return {
    workspace,
    task,
    policy,
    capturedInputs: {
      taskDigest,
      definitionDigest: definitionDigest(workspace, task),
      policyDigest: policy.digest,
      sources: (await fingerprintSources(workspace, task)).map(({ id, digest }) => ({
        id,
        digest,
      })),
    },
  };
}
const previewIdentity = (
  manifest: Pick<CandidateObservation, 'input' | 'inputDigest' | 'capturedInputs' | 'capture'>,
) => ({
  input: manifest.input,
  inputDigest: manifest.inputDigest,
  capturedInputs: manifest.capturedInputs,
  capture: manifest.capture,
});

async function prepare(root: string, taskId: string, value: unknown) {
  const input = candidateObservationInputSchema.parse(value);
  if (Buffer.byteLength(canonical(input)) > maxMetadataBytes / 2)
    throw new Error('Observation declaration exceeds the bounded metadata budget');
  const candidate = await readCandidate(root, taskId, input.candidate.id);
  if (
    candidate.state !== 'available' ||
    !candidate.manifest ||
    candidate.digest !== input.candidate.digest
  )
    throw new Error('The exact candidate archive is unavailable or its digest differs');
  validateReferences(input, candidate.manifest);
  const before = await binding(root, taskId);
  if (
    input.capture.source &&
    !taskSources(before.workspace, before.task).some((source) => source.id === input.capture.source)
  )
    throw new Error('Capture source is outside task sources');
  const file = await resolveFileRef(before.workspace, input.capture);
  if (isContextExcluded(before.policy, file))
    throw new Error('Capture is excluded by context policy');
  const bytes = await readBounded(file, maxCaptureBytes);
  if (!bytes.length || sha256(bytes) !== input.capture.expectedSha256)
    throw new Error('Capture original differs from the expected SHA-256');
  const capture = parseCapture(bytes, Date.now());
  const current = await binding(root, taskId);
  if (canonical(before.capturedInputs) !== canonical(current.capturedInputs))
    throw new Error('Task inputs changed during capture archival');
  const candidateAfter = await readCandidate(root, taskId, input.candidate.id);
  if (candidateAfter.state !== 'available' || candidateAfter.digest !== input.candidate.digest)
    throw new Error('Candidate archive changed during capture archival');
  const identity = {
    input,
    inputDigest: sha256(canonical(input)),
    capturedInputs: before.capturedInputs,
    capture: {
      path: 'capture.json' as const,
      original: {
        ...(input.capture.source ? { source: input.capture.source } : {}),
        path: input.capture.path,
      },
      bytes: bytes.length,
      sha256: sha256(bytes),
    },
  };
  return {
    root: before.workspace.root,
    bytes,
    identity,
    digest: sha256(canonical(identity)),
    derived: derive(input, candidate.manifest, capture),
  };
}

export async function previewCandidateObservation(root: string, taskId: string, value: unknown) {
  const prepared = await prepare(root, taskId, value);
  return {
    kind: 'candidate-observation-preview' as const,
    taskId,
    ...prepared.identity,
    digest: prepared.digest,
    ...prepared.derived,
    trust,
    note,
  };
}

type ReadBudget = {
  metadata: number;
  capture: number;
  candidateOriginals: number;
  candidates: Map<string, Awaited<ReturnType<typeof readCandidate>>>;
  exceeded: boolean;
};

async function inspectObservation(
  root: string,
  taskId: string,
  id: string,
  budget?: ReadBudget,
  selectedCandidate?: CandidateObservationInput['candidate'],
): Promise<CandidateObservationView | null> {
  root = await realpath(root);
  const directory = location(taskId, id),
    path = `${directory}/manifest.json`;
  const base = { kind: 'candidate-observation' as const, taskId, id, path };
  let digest: string | null = null;
  let manifest: CandidateObservation | null = null;
  try {
    const bytes = await readBounded(await boundedPath(root, path), maxMetadataBytes);
    if (budget) {
      budget.metadata += bytes.length;
      if (budget.metadata > 1024 * 1024) {
        budget.exceeded = true;
        throw new Error('Observation index metadata budget exceeded');
      }
    }
    digest = sha256(bytes);
    manifest = candidateObservationSchema.parse(JSON.parse(bytes.toString('utf8')));
    if (manifest.id !== id || manifest.taskId !== taskId || manifest.input.id !== id)
      throw new Error('Observation archive identity does not match its location');
    if (
      manifest.inputDigest !== sha256(canonical(manifest.input)) ||
      manifest.previewDigest !== sha256(canonical(previewIdentity(manifest)))
    )
      throw new Error('Observation manifest bindings are inconsistent');
    // For candidate navigation, inspect only matching capture originals. Other
    // manifests consume the same metadata budget but never trigger capture reads.
    if (selectedCandidate && canonical(manifest.input.candidate) !== canonical(selectedCandidate))
      return null;
    const original = manifest.input.capture;
    if (
      canonical(manifest.capture.original) !==
        canonical({
          ...(original.source ? { source: original.source } : {}),
          path: original.path,
        }) ||
      manifest.capture.sha256 !== original.expectedSha256
    )
      throw new Error('Observation original does not match the submitted capture reference');
    if (
      original.source &&
      !manifest.capturedInputs.sources.some((source) => source.id === original.source)
    )
      throw new Error('Observation capture is outside its archived source scope');
    if (
      new Set(manifest.capturedInputs.sources.map((source) => source.id)).size !==
      manifest.capturedInputs.sources.length
    )
      throw new Error('Observation captured source identities are duplicated');
    if (budget) {
      budget.capture += manifest.capture.bytes;
      if (budget.capture > 32 * 1024 * 1024) {
        budget.exceeded = true;
        throw new Error('Observation index capture budget exceeded');
      }
    }
    const capturedBytes = await readBounded(
      await boundedPath(root, `${directory}/${manifest.capture.path}`),
      maxCaptureBytes,
    );
    if (
      capturedBytes.length !== manifest.capture.bytes ||
      sha256(capturedBytes) !== manifest.capture.sha256
    )
      throw new Error('Archived capture is missing or has changed');
    const capture = parseCapture(capturedBytes, Date.parse(manifest.createdAt));
    const candidateKey = `${manifest.input.candidate.id}:${manifest.input.candidate.digest}`;
    let candidate = budget?.candidates.get(candidateKey);
    if (!candidate) {
      candidate = await readCandidate(root, taskId, manifest.input.candidate.id);
      if (budget) {
        budget.candidateOriginals += candidate.manifest?.totalBytes ?? 16 * 1024 * 1024;
        budget.candidates.set(candidateKey, candidate);
        if (budget.candidateOriginals > 32 * 1024 * 1024) {
          budget.exceeded = true;
          throw new Error('Observation index candidate-original budget exceeded');
        }
      }
    }
    if (
      candidate.state !== 'available' ||
      !candidate.manifest ||
      candidate.digest !== manifest.input.candidate.digest
    )
      throw new Error('The exact candidate archive is unavailable or has changed');
    return {
      ...base,
      state: 'available',
      digest,
      reference: { id, digest },
      manifest,
      ...derive(manifest.input, candidate.manifest, capture),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && digest === null) {
      try {
        await lstat(await boundedPath(root, directory));
      } catch (missing) {
        if ((missing as NodeJS.ErrnoException).code === 'ENOENT')
          return {
            ...base,
            state: 'absent',
            digest: null,
            reference: null,
            manifest: null,
            ...unknown(),
          };
      }
    }
    return {
      ...base,
      state: 'unknown',
      digest,
      reference: digest ? { id, digest } : null,
      manifest,
      ...unknown([String(error)]),
    };
  }
}

export async function readCandidateObservation(root: string, taskId: string, id: string) {
  return (await inspectObservation(root, taskId, id))!;
}

export async function saveCandidateObservation(root: string, taskId: string, value: unknown) {
  root = await realpath(root);
  const input = candidateObservationInputSchema.parse(value);
  const existing = async () => {
    const observation = await readCandidateObservation(root, taskId, input.id);
    if (observation.state === 'absent') return null;
    if (observation.state !== 'available' || !observation.manifest || !observation.reference)
      throw new Error('Observation archive is incomplete or invalid; it was preserved');
    if (canonical(observation.manifest.input) !== canonical(input))
      throw new Error('Observation identity already exists with different input');
    return {
      kind: 'candidate-observation-saved' as const,
      taskId,
      id: input.id,
      saved: true as const,
      alreadyRecorded: true,
      reference: observation.reference,
      path: observation.path,
      observation,
    };
  };
  const prior = await existing();
  if (prior) return prior;
  return withLock(root, async () => {
    const concurrent = await existing();
    if (concurrent) return concurrent;
    const prepared = await prepare(root, taskId, input);
    const manifest = candidateObservationSchema.parse({
      version: 1,
      id: input.id,
      taskId,
      createdAt: new Date().toISOString(),
      trust,
      ...prepared.identity,
      previewDigest: prepared.digest,
    });
    const bytes = JSON.stringify(manifest, null, 2) + '\n';
    if (Buffer.byteLength(bytes) > maxMetadataBytes)
      throw new Error('Observation manifest exceeds the bounded metadata budget');
    await makePrivateDir(root, location(taskId));
    const directory = await boundedPath(root, location(taskId, input.id), true);
    await mkdir(directory, { mode: 0o700 });
    await writeNew(`${directory}/capture.json`, prepared.bytes);
    await writeNew(`${directory}/manifest.json`, bytes);
    const observation = await readCandidateObservation(root, taskId, input.id);
    return {
      kind: 'candidate-observation-saved' as const,
      taskId,
      id: input.id,
      saved: true as const,
      alreadyRecorded: false,
      reference: { id: input.id, digest: sha256(bytes) },
      path: `${location(taskId, input.id)}/manifest.json`,
      observation,
    };
  });
}

export async function listCandidateObservations(
  root: string,
  taskId: string,
  options: { limit?: number; candidate?: CandidateObservationInput['candidate'] } = {},
) {
  const selected =
    options.candidate === undefined
      ? undefined
      : candidateObservationInputSchema.shape.candidate.parse(options.candidate);
  const limit = options.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 64)
    throw new Error('Observation list limit must be 1 to 64');
  root = await realpath(root);
  const records: CandidateObservationView[] = [],
    issues: string[] = [];
  let truncated = false,
    scanned = 0;
  const budget: ReadBudget = {
    metadata: 0,
    capture: 0,
    candidateOriginals: 0,
    candidates: new Map(),
    exceeded: false,
  };
  try {
    const directory = await opendir(await boundedPath(root, location(taskId)));
    for await (const entry of directory) {
      if (++scanned > 64) {
        truncated = true;
        break;
      }
      if (!uuid.test(entry.name)) continue;
      if (records.length === limit) {
        truncated = true;
        break;
      }
      const record = await inspectObservation(root, taskId, entry.name, budget, selected);
      if (record) {
        if (
          !selected ||
          (record.manifest && canonical(record.manifest.input.candidate) === canonical(selected))
        )
          records.push(record);
        else if (record.state === 'unknown')
          issues.push(
            'An unreadable observation may be missing from this candidate index: ' + entry.name,
          );
      }
      if (budget.exceeded) {
        truncated = true;
        break;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') issues.push(String(error));
  }
  return {
    kind: 'candidate-observations' as const,
    taskId,
    records,
    issues,
    truncated,
    trust,
    note,
  };
}
