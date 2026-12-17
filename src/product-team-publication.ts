import { z } from 'zod';
import { canonical, sha256, withLock } from './files.js';
import { readProductArtifact, readProductCandidate } from './product-workspace.js';
import { readCandidate } from './experience-candidates.js';
import { readTask } from './task.js';
import { openWorkspace } from './workspace.js';
import { receiptIndex, inspectReceiptArtifacts } from './review-receipts.js';
import { selectedVerificationContext } from './verification-context.js';
import { PRODUCT_TEAM_ARTIFACT_BYTES } from './product-team-artifacts.js';
import { readTeamLink } from './team-links.js';
import {
  listTeamLocal,
  openTeamClient,
  optionalTeamLocal,
  readTeamLocal,
  readTeamRemoteWrite,
  writeTeamLocal,
} from './team-client.js';
import {
  inspectTeamCandidatePublication,
  previewTeamCandidatePublication,
  publishTeamCandidate,
} from './team-candidates.js';
import { TeamResponseError } from './team-share.js';
import {
  teamCandidateCompositionSchema,
  teamCandidateEvidenceSchema,
  teamCandidatePublicationInputSchema,
  teamUuidSchema,
} from './schema.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const localId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const inputBase = teamCandidatePublicationInputSchema.omit({ url: true, composition: true });
const legacyInputSchema = inputBase.extend({ artifactId: localId });
const inputSchema = inputBase.extend({
  artifactIds: z
    .array(localId)
    .min(1)
    .max(16)
    .refine((ids) => new Set(ids).size === ids.length, 'Choose each original file once.'),
});
export { inputSchema as productTeamPublicationInputSchema };

function normalizedInput(value: unknown): z.infer<typeof inputSchema> {
  const parsed = z.union([inputSchema, legacyInputSchema]).parse(value);
  if ('artifactIds' in parsed) return parsed;
  const { artifactId, ...input } = parsed;
  return { ...input, artifactIds: [artifactId] };
}
const artifactSchema = z.strictObject({
  id: localId,
  name: z
    .string()
    .min(1)
    .max(240)
    .refine((value) => !/[\u0000-\u001f\u007f/\\]/.test(value)),
  size: z.number().int().min(0).max(PRODUCT_TEAM_ARTIFACT_BYTES),
  sha256: hash,
  mediaType: z.enum([
    'text/markdown',
    'application/json',
    'text/plain',
    'application/octet-stream',
  ]),
});
const fileSchema = artifactSchema.extend({
  teamArtifactId: teamUuidSchema,
  url: z.string(),
  componentIds: z.array(localId).min(1).max(16),
});
const commonShape = {
  taskId: localId,
  linkDigest: hash,
  connectionId: teamUuidSchema,
  connectionDigest: hash,
  target: z.strictObject({ origin: z.string(), teamId: teamUuidSchema, memberId: localId }),
  team: z.strictObject({
    id: teamUuidSchema,
    name: z.string(),
    memberId: localId,
    memberName: z.string(),
  }),
  requirement: z.strictObject({
    id: localId,
    title: z.string(),
    contentRevision: z.number().int().positive(),
  }),
  candidate: z.strictObject({
    id: teamUuidSchema,
    digest: hash,
    component: localId,
    title: z.string(),
  }),
  url: z.string(),
  publicationInput: teamCandidatePublicationInputSchema,
  binding: z.strictObject({ workspaceId: z.string(), configDigest: hash, taskDigest: hash }),
};
// Preserve version-one records exactly for their original digest check. Only the
// in-memory view is normalized; all new records have one artifact array.
const legacyPreparedSchema = z.strictObject({
  ...commonShape,
  input: legacyInputSchema,
  artifact: artifactSchema,
});
const preparedSchema = z.strictObject({
  ...commonShape,
  input: inputSchema,
  artifacts: z.array(fileSchema).min(1).max(16),
  composition: teamCandidateCompositionSchema,
  evidence: teamCandidateEvidenceSchema.optional(),
});
const requestSchema = z.discriminatedUnion('version', [
  legacyPreparedSchema.extend({
    version: z.literal(1),
    digest: hash,
    createdAt: z.string().datetime(),
  }),
  preparedSchema.extend({ version: z.literal(2), digest: hash, createdAt: z.string().datetime() }),
]);
type Prepared = z.infer<typeof preparedSchema>;
type Request = z.infer<typeof requestSchema>;
type File = z.infer<typeof fileSchema>;
type Basis = Prepared | Request;
type UploadState = 'not-started' | 'unknown' | 'stored' | 'rejected';
type FileStatus = File & { uploadState: UploadState; issue?: string };
const uploadedSchema = z.object({
  id: teamUuidSchema,
  name: z.string(),
  mediaType: z.string(),
  size: z.number().int().min(0),
  sha256: hash,
  uploadedBy: z.object({ id: localId }),
});
const receiptSchema = z.strictObject({ requestDigest: hash, artifact: uploadedSchema });
const failureSchema = z.strictObject({
  requestDigest: hash,
  state: z.enum(['rejected', 'unknown']),
  issue: z.string().max(2048),
});
const attemptSchema = z.strictObject({ requestDigest: hash, teamArtifactId: teamUuidSchema });
const directory = '.clinx/team-product-publications';
const pathFor = (id: string, file: string) =>
  directory + '/' + teamUuidSchema.parse(id) + '/' + file + '.json';
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
const message = (error: unknown) =>
  error instanceof Error ? error.message.slice(0, 2048) : 'The result submission is unconfirmed.';
export class ProductTeamPublicationError extends Error {
  constructor(
    message: string,
    readonly notRecorded = false,
  ) {
    super(message);
    this.name = 'ProductTeamPublicationError';
  }
}
function fixedFiles(value: Basis): File[] {
  if ('artifacts' in value) return value.artifacts;
  return [
    {
      ...value.artifact,
      teamArtifactId: value.input.requestId,
      url: value.url,
      componentIds: [value.input.candidate.component],
    },
  ];
}
function filePath(record: Request, file: File, kind: 'upload' | 'failure' | 'attempt') {
  if (record.version === 1)
    return pathFor(record.input.requestId, kind === 'failure' ? 'upload-failure' : kind);
  return pathFor(record.input.requestId, 'files/' + file.teamArtifactId + '/' + kind);
}
function uploadId(requestId: string, artifactId: string, index: number) {
  if (index === 0) return requestId;
  const digest = sha256('clinx-product-artifact\0' + requestId + '\0' + artifactId);
  return (
    digest.slice(0, 8) +
    '-' +
    digest.slice(8, 12) +
    '-5' +
    digest.slice(13, 16) +
    '-a' +
    digest.slice(17, 20) +
    '-' +
    digest.slice(20, 32)
  );
}
function display(value: Basis, files?: FileStatus[]) {
  const artifacts =
    files ?? fixedFiles(value).map((file) => ({ ...file, uploadState: 'not-started' as const }));
  return {
    taskId: value.taskId,
    team: value.team,
    requirement: value.requirement,
    candidate: value.candidate,
    artifacts,
    // Read compatibility for clients that displayed the previous single-file response.
    artifact: fixedFiles(value)[0],
    url: value.url,
    ...('composition' in value ? { composition: value.composition, evidence: value.evidence } : {}),
  };
}
function digestOf(record: Request) {
  const { version: _v, digest: _d, createdAt: _c, ...prepared } = record;
  return sha256(canonical(prepared));
}
async function readRequest(root: string, taskId: string, id: string): Promise<Request> {
  const record = await readTeamLocal(root, pathFor(id, 'request'), requestSchema);
  const files = fixedFiles(record);
  if (
    record.taskId !== taskId ||
    record.input.requestId !== id ||
    record.digest !== digestOf(record) ||
    record.url !== files[0]!.url ||
    record.publicationInput.url !== record.url ||
    record.publicationInput.requestId !== id ||
    record.publicationInput.linkId !== record.input.linkId ||
    canonical(record.publicationInput.candidate) !== canonical(record.input.candidate) ||
    canonical(record.publicationInput.verification ?? null) !==
      canonical(record.input.verification ?? null) ||
    files.some(
      (file) => file.url !== record.target.origin + '/app/team/artifacts/' + file.teamArtifactId,
    )
  )
    throw new ProductTeamPublicationError(
      'The saved submission has a different original identity or content.',
    );
  if (
    record.version === 2 &&
    (canonical(record.composition) !== canonical(record.publicationInput.composition) ||
      canonical(record.artifacts) !== canonical(record.composition.artifacts) ||
      canonical(record.input.artifactIds) !== canonical(record.artifacts.map((file) => file.id)) ||
      record.artifacts.some((file, index) => file.teamArtifactId !== uploadId(id, file.id, index)))
  )
    throw new ProductTeamPublicationError(
      'The fixed composition differs from its reviewed original selection.',
    );
  return record;
}
async function existingRequest(root: string, taskId: string, id: string) {
  try {
    return await readRequest(root, taskId, id);
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
async function clientFor(root: string, record: Basis) {
  const [link, client] = await Promise.all([
    readTeamLink(root, record.input.linkId),
    openTeamClient(root, record.connectionId),
  ]);
  if (
    link.state !== 'saved' ||
    link.taskId !== record.taskId ||
    link.digest !== record.linkDigest ||
    client.record.digest !== record.connectionDigest ||
    client.record.origin !== record.target.origin ||
    client.identity.workspace.id !== record.target.teamId ||
    client.identity.member.id !== record.target.memberId
  )
    throw new ProductTeamPublicationError(
      'The selected work or original team member connection changed.',
    );
  return client;
}
async function publishingClientFor(root: string, record: Basis) {
  const client = await clientFor(root, record);
  if (!['maintainer', 'contributor'].includes(client.identity.member.role))
    throw new ProductTeamPublicationError('This current team role cannot submit result files.');
  return client;
}
async function prepare(root: string, taskId: string, value: unknown): Promise<Prepared> {
  localId.parse(taskId);
  const input = normalizedInput(value);
  const link = await readTeamLink(root, input.linkId);
  if (link.state !== 'saved' || link.taskId !== taskId)
    throw new ProductTeamPublicationError('Select the saved team association for this local work.');
  const candidate = await readProductCandidate(
    root,
    taskId,
    input.candidate.id,
    input.candidate.digest,
  );
  const selectedIds = input.candidate.components ?? [input.candidate.component];
  const components = candidate.components.filter((item) => selectedIds.includes(item.id));
  const primary = components.find((item) => item.id === input.candidate.component);
  if (
    !primary ||
    components.length !== selectedIds.length ||
    new Set(selectedIds).size !== selectedIds.length
  )
    throw new ProductTeamPublicationError(
      'Choose the original result components, including its primary entry.',
    );
  if (
    input.artifactIds.some(
      (id) => !components.some((component) => component.artifacts.includes(id)),
    )
  )
    throw new ProductTeamPublicationError(
      'A selected original file does not belong to the selected components.',
      true,
    );
  for (const component of components) {
    const missingDependencies = component.dependsOn.filter((id) => !selectedIds.includes(id));
    if (missingDependencies.length)
      throw new ProductTeamPublicationError(
        'Include required components for ' +
          component.title +
          ': ' +
          missingDependencies.join(', '),
        true,
      );
    const missingFiles = component.artifacts.filter((id) => !input.artifactIds.includes(id));
    if (missingFiles.length)
      throw new ProductTeamPublicationError(
        'Include required original files for ' + component.title + ': ' + missingFiles.join(', '),
        true,
      );
  }
  const client = await openTeamClient(root, link.connectionId);
  if (!['maintainer', 'contributor'].includes(client.identity.member.role))
    throw new ProductTeamPublicationError('This team role cannot submit result files.', true);
  const artifacts: File[] = [];
  for (const [index, id] of input.artifactIds.entries()) {
    const original = await readProductArtifact(
      root,
      taskId,
      input.candidate.id,
      id,
      input.candidate.digest,
    );
    const teamArtifactId = uploadId(input.requestId, id, index);
    artifacts.push(
      fileSchema.parse({
        id,
        teamArtifactId,
        name: original.content.name,
        size: original.bytes.length,
        sha256: original.content.sha256,
        mediaType:
          original.content.kind === 'binary'
            ? 'application/octet-stream'
            : original.content.format === 'markdown'
              ? 'text/markdown'
              : original.content.format === 'json'
                ? 'application/json'
                : 'text/plain',
        url: client.record.origin + '/app/team/artifacts/' + teamArtifactId,
        componentIds: components
          .filter((component) => component.artifacts.includes(id))
          .map((component) => component.id),
      }),
    );
  }
  const composition = teamCandidateCompositionSchema.parse({
    candidate: { id: input.candidate.id, digest: input.candidate.digest },
    components: components.map(({ id, title, dependsOn, artifacts }) => ({
      id,
      title,
      dependsOn,
      artifacts,
    })),
    artifacts,
  });
  const publicationInput = teamCandidatePublicationInputSchema.parse({
    requestId: input.requestId,
    linkId: input.linkId,
    candidate: input.candidate,
    ...(input.verification ? { verification: input.verification } : {}),
    url: artifacts[0]!.url,
    composition,
    summary:
      input.summary ??
      components.map((item) => item.title).join(' + ') + ' · ' + artifacts.length + ' file(s)',
  });
  const publication = await previewTeamCandidatePublication(root, publicationInput);
  const context = z
    .object({ local: preparedSchema.shape.binding, linkDigest: hash })
    .parse(publication.record.context);
  if (context.linkDigest !== link.digest)
    throw new ProductTeamPublicationError('The association changed during preparation.');
  const prepared = preparedSchema.parse({
    input,
    taskId,
    linkDigest: link.digest,
    connectionId: link.connectionId,
    connectionDigest: client.record.digest,
    target: {
      origin: client.record.origin,
      teamId: client.identity.workspace.id,
      memberId: client.identity.member.id,
    },
    team: {
      id: client.identity.workspace.id,
      name: client.identity.workspace.name,
      memberId: client.identity.member.id,
      memberName: client.identity.member.name,
    },
    requirement: {
      id: link.requirementId,
      title: publication.requirement.title,
      contentRevision: publication.requirement.contentRevision,
    },
    candidate: {
      id: candidate.id,
      digest: candidate.digest,
      component: primary.id,
      title: candidate.title,
    },
    artifacts,
    composition,
    url: artifacts[0]!.url,
    publicationInput,
    binding: context.local,
    ...(publication.candidate.evidence ? { evidence: publication.candidate.evidence } : {}),
  });
  client.guard(prepared);
  return prepared;
}
export async function previewProductTeamPublication(root: string, taskId: string, value: unknown) {
  let prepared: Prepared;
  try {
    prepared = await prepare(root, taskId, value);
  } catch (error) {
    throw new ProductTeamPublicationError(message(error), true);
  }
  return {
    input: prepared.input,
    digest: sha256(canonical(prepared)),
    ...display(prepared),
    executed: false as const,
    acceptance: 'not-assessed' as const,
  };
}
function matchedArtifact(record: Request, file: File, value: unknown) {
  const artifact = uploadedSchema.parse(value);
  if (
    artifact.id !== file.teamArtifactId ||
    artifact.name !== file.name ||
    artifact.mediaType !== file.mediaType ||
    artifact.size !== file.size ||
    artifact.sha256 !== file.sha256 ||
    artifact.uploadedBy.id !== record.target.memberId
  )
    throw new ProductTeamPublicationError(
      'The upload receipt does not match this reviewed original file.',
    );
  return artifact;
}
async function retainUpload(root: string, record: Request, file: File, value: unknown) {
  const artifact = matchedArtifact(record, file, value),
    receipt = { requestDigest: record.digest, artifact };
  await withLock(root, async () => {
    const path = filePath(record, file, 'upload');
    const current = await optionalTeamLocal(root, path, receiptSchema);
    if (current) {
      if (canonical(current) !== canonical(receipt))
        throw new ProductTeamPublicationError('A different upload receipt is retained.');
    } else await writeTeamLocal(root, path, receipt);
  });
  return artifact;
}
async function uploadReceipt(root: string, record: Request, file: File, refresh = false) {
  const saved = await optionalTeamLocal(root, filePath(record, file, 'upload'), receiptSchema);
  if (saved) {
    if (saved.requestDigest !== record.digest)
      throw new ProductTeamPublicationError('The upload receipt belongs to another request.');
    const matched = matchedArtifact(record, file, saved.artifact);
    if (!refresh) return matched;
  }
  const client = await clientFor(root, record);
  const observed = z
    .discriminatedUnion('state', [
      z.object({ state: z.literal('not_committed') }),
      z.object({ state: z.literal('committed'), artifact: uploadedSchema }),
    ])
    .parse(await client.artifactReceipt(file.teamArtifactId));
  return observed.state === 'committed'
    ? retainUpload(root, record, file, observed.artifact)
    : null;
}
async function fileStatuses(root: string, record: Request, refresh = false): Promise<FileStatus[]> {
  const output: FileStatus[] = [];
  for (const file of fixedFiles(record)) {
    const saved = await optionalTeamLocal(root, filePath(record, file, 'upload'), receiptSchema);
    const attempt =
      record.version === 1
        ? true
        : await optionalTeamLocal(root, filePath(record, file, 'attempt'), attemptSchema);
    if (
      attempt &&
      attempt !== true &&
      (attempt.requestDigest !== record.digest || attempt.teamArtifactId !== file.teamArtifactId)
    )
      throw new ProductTeamPublicationError(
        'The file attempt belongs to another exact submission.',
      );
    if (!saved && !attempt) {
      output.push({ ...file, uploadState: 'not-started' });
      continue;
    }
    let issue: string | undefined;
    try {
      if (await uploadReceipt(root, record, file, refresh)) {
        output.push({ ...file, uploadState: 'stored' });
        continue;
      }
    } catch (error) {
      issue = message(error);
    }
    const failure = await optionalTeamLocal(root, filePath(record, file, 'failure'), failureSchema);
    if (failure && failure.requestDigest !== record.digest)
      throw new ProductTeamPublicationError('The upload failure belongs to another request.');
    output.push({
      ...file,
      uploadState: failure?.state === 'rejected' ? 'rejected' : 'unknown',
      issue:
        failure?.issue ??
        issue ??
        'This file upload is unconfirmed; inspect its exact receipt without resending it.',
    });
  }
  return output;
}
function status(
  record: Request,
  state: string,
  files: FileStatus[],
  extra: Record<string, unknown> = {},
) {
  return {
    state,
    requestId: record.input.requestId,
    digest: record.digest,
    ...display(record, files),
    executed: false as const,
    acceptance: 'not-assessed' as const,
    canContinue: false,
    ...extra,
  };
}
function pendingStatus(record: Request, files: FileStatus[], issue?: string) {
  const rejected = files.find((file) => file.uploadState === 'rejected');
  const unknown = files.find((file) => file.uploadState === 'unknown');
  const pending = files.some((file) => file.uploadState === 'not-started');
  return status(
    record,
    rejected ? 'rejected' : unknown ? 'upload-unknown' : pending ? 'upload-pending' : 'ready',
    files,
    {
      canContinue: !rejected && !unknown,
      issue:
        issue ??
        rejected?.issue ??
        unknown?.issue ??
        (pending
          ? 'Some selected original files have not started uploading. Continue this reviewed submission.'
          : 'All selected files are stored; the one fixed candidate submission has not started.'),
    },
  );
}
async function candidateStatus(root: string, record: Request) {
  try {
    const existing = await readTeamRemoteWrite(root, record.input.requestId);
    if (
      existing.taskId !== record.taskId ||
      canonical(existing.input) !== canonical(record.publicationInput)
    )
      throw new ProductTeamPublicationError(
        'The candidate request belongs to a different exact result.',
      );
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
  const observed = await inspectTeamCandidatePublication(
    root,
    record.input.requestId,
    record.taskId,
  );
  const files = fixedFiles(record).map((file) => ({ ...file, uploadState: 'stored' as const }));
  return status(
    record,
    observed.state === 'confirmed'
      ? 'confirmed'
      : observed.state === 'rejected'
        ? 'rejected'
        : 'publication-unknown',
    files,
    {
      publication: {
        state: observed.state,
        requestId: observed.requestId,
        candidate: observed.candidate,
        receipt: observed.receipt,
      },
      ...(observed.issue ? { issue: observed.issue } : {}),
    },
  );
}
/** GET only observes existing upload/publication receipts; it never starts a file or candidate POST. */
export async function inspectProductTeamPublication(root: string, taskId: string, id: string) {
  const record = await existingRequest(root, taskId, id);
  if (!record) return { state: 'not-recorded', notRecorded: true, requestId: id, taskId };
  const candidate = await candidateStatus(root, record);
  return candidate ?? pendingStatus(record, await fileStatuses(root, record));
}
async function currentPublication(root: string, record: Request) {
  const preview = await previewTeamCandidatePublication(root, record.publicationInput);
  const binding = z
    .object({ local: preparedSchema.shape.binding })
    .parse(preview.record.context).local;
  if (
    canonical(binding) !== canonical(record.binding) ||
    (record.version === 2 &&
      canonical(preview.candidate.evidence ?? null) !== canonical(record.evidence ?? null))
  )
    throw new ProductTeamPublicationError(
      'Local work or the selected check evidence changed after this composition was reviewed.',
    );
  await publishingClientFor(root, record);
  return preview;
}
async function publishStoredFiles(root: string, record: Request) {
  const prior = await candidateStatus(root, record);
  if (prior) return prior;
  const files = await fileStatuses(root, record, true);
  if (files.some((file) => file.uploadState !== 'stored')) return pendingStatus(record, files);
  const preview = await currentPublication(root, record);
  await publishTeamCandidate(root, record.publicationInput, preview.digest);
  // Use the same exact recorded mapping and matched receipt as a subsequent GET.
  // The initial response never derives a candidate identity from a URL or filename.
  const result = await inspectTeamCandidatePublication(root, record.input.requestId, record.taskId);
  return status(
    record,
    result.state === 'confirmed'
      ? 'confirmed'
      : result.state === 'rejected'
        ? 'rejected'
        : 'publication-unknown',
    files,
    {
      publication: {
        state: result.state,
        requestId: result.requestId,
        candidate: result.candidate,
        receipt: result.receipt,
      },
      ...(result.issue ? { issue: result.issue } : {}),
    },
  );
}
async function drive(root: string, record: Request) {
  const prior = await candidateStatus(root, record);
  if (prior) return prior;
  let files = await fileStatuses(root, record);
  if (files.some((file) => ['unknown', 'rejected'].includes(file.uploadState)))
    return pendingStatus(record, files);
  await currentPublication(root, record);
  for (const file of files.filter((file) => file.uploadState === 'not-started')) {
    let ownsAttempt = false;
    await withLock(root, async () => {
      const prior = await optionalTeamLocal(root, filePath(record, file, 'attempt'), attemptSchema);
      if (prior) return;
      await writeTeamLocal(root, filePath(record, file, 'attempt'), {
        requestDigest: record.digest,
        teamArtifactId: file.teamArtifactId,
      });
      ownsAttempt = true;
    });
    if (!ownsAttempt)
      return inspectProductTeamPublication(root, record.taskId, record.input.requestId);
    let dispatched = false;
    try {
      const original = await readProductArtifact(
        root,
        record.taskId,
        record.input.candidate.id,
        file.id,
        record.input.candidate.digest,
      );
      if (original.bytes.length !== file.size || sha256(original.bytes) !== file.sha256)
        throw new ProductTeamPublicationError('The selected original file changed before upload.');
      const client = await publishingClientFor(root, record);
      dispatched = true;
      const reply = z.object({ artifact: uploadedSchema }).parse(
        await client.uploadArtifact(file.teamArtifactId, {
          name: file.name,
          mediaType: file.mediaType,
          bytes: original.bytes,
        }),
      );
      await retainUpload(root, record, file, reply.artifact);
    } catch (error) {
      const observation = {
        requestDigest: record.digest,
        state:
          !dispatched || (error instanceof TeamResponseError && error.rejected)
            ? ('rejected' as const)
            : ('unknown' as const),
        issue: message(error),
      };
      try {
        await writeTeamLocal(root, filePath(record, file, 'failure'), observation);
      } catch {
        /* The immutable attempt forbids replay. */
      }
      return inspectProductTeamPublication(root, record.taskId, record.input.requestId);
    }
  }
  try {
    return await publishStoredFiles(root, record);
  } catch (error) {
    const prior = await candidateStatus(root, record);
    if (prior) return prior;
    files = await fileStatuses(root, record);
    return pendingStatus(record, files, message(error));
  }
}
export async function submitProductTeamPublication(
  root: string,
  taskId: string,
  value: unknown,
  expectedPreviewDigest: string,
) {
  let input: z.infer<typeof inputSchema>;
  try {
    input = normalizedInput(value);
    hash.parse(expectedPreviewDigest);
  } catch {
    throw new ProductTeamPublicationError('The result file selection is invalid.', true);
  }
  const existing = await existingRequest(root, taskId, input.requestId);
  if (existing) {
    if (
      existing.digest !== expectedPreviewDigest ||
      canonical(normalizedInput(existing.input)) !== canonical(input)
    )
      throw new ProductTeamPublicationError(
        'This request already belongs to a different reviewed selection.',
      );
    return inspectProductTeamPublication(root, taskId, input.requestId);
  }
  let prepared: Prepared;
  try {
    prepared = await prepare(root, taskId, input);
    if (sha256(canonical(prepared)) !== expectedPreviewDigest)
      throw new Error('The result, scope or original files changed after preview.');
  } catch (error) {
    throw new ProductTeamPublicationError(message(error), true);
  }
  let reserved: Request | null = null;
  await withLock(root, async () => {
    const prior = await existingRequest(root, taskId, input.requestId);
    if (prior) {
      if (
        prior.digest !== expectedPreviewDigest ||
        canonical(normalizedInput(prior.input)) !== canonical(input)
      )
        throw new ProductTeamPublicationError(
          'This request already records a different selection.',
        );
      return;
    }
    const record = requestSchema.parse({
      ...prepared,
      version: 2,
      digest: expectedPreviewDigest,
      createdAt: new Date().toISOString(),
    });
    await writeTeamLocal(root, pathFor(input.requestId, 'request'), record);
    reserved = record;
  });
  if (!reserved) return inspectProductTeamPublication(root, taskId, input.requestId);
  return drive(root, reserved);
}
export async function continueProductTeamPublication(
  root: string,
  taskId: string,
  id: string,
  expectedDigest: string,
) {
  hash.parse(expectedDigest);
  const record = await readRequest(root, taskId, id);
  if (record.digest !== expectedDigest)
    throw new ProductTeamPublicationError('The original composition has a different digest.');
  return drive(root, record);
}
export async function listProductTeamPublications(root: string, taskId: string) {
  const result = await listTeamLocal(root, directory, async (id) => {
    const record = await readTeamLocal(root, pathFor(id, 'request'), requestSchema);
    return record.taskId === taskId ? inspectProductTeamPublication(root, taskId, id) : null;
  });
  return { ...result, records: result.records.filter((value) => value !== null) };
}

/** Existing check receipts for the exact local candidate contract. No check or model is started. */
export async function productTeamVerificationChoices(
  root: string,
  taskId: string,
  candidateId: string,
  candidateDigest: string,
) {
  teamUuidSchema.parse(candidateId);
  hash.parse(candidateDigest);
  const [saved, current] = await Promise.all([
    readCandidate(root, taskId, candidateId),
    readTask(await openWorkspace(root), taskId),
  ]);
  if (saved.state !== 'available' || saved.digest !== candidateDigest || !saved.manifest)
    throw new ProductTeamPublicationError('The selected original candidate is unavailable.');
  if (saved.manifest.capturedInputs.taskDigest !== current.taskDigest)
    return {
      choices: [],
      issues: [],
      truncated: false,
      blockedReason:
        'This result was captured for an older task scope; capture the current result before choosing its checks.',
      executed: false as const,
    };
  const index = await receiptIndex(root, taskId);
  const choices: Array<{
    selection: { receipt: string; claim: string; digest: string };
    startedAt: string;
    finishedAt: string;
    applicability: string;
    decision: string;
    items: Array<{
      obligationId: string;
      description: string;
      disposition: string;
      reason: string;
    }>;
  }> = [];
  const issues = [...index.issues];
  for (const row of index.records.slice(0, 32)) {
    try {
      const receipt = await inspectReceiptArtifacts(root, taskId, row.path);
      const selected = await selectedVerificationContext(root, taskId, {
        receipt: row.path,
        claim: row.claim,
        digest: receipt.receiptDigest,
      });
      choices.push({
        selection: selected.selection,
        startedAt: row.startedAt,
        finishedAt: row.finishedAt,
        applicability: selected.verdict.applicability,
        decision: selected.verdict.decision,
        items: selected.verdict.obligations.map((item) => ({
          obligationId: item.id,
          description:
            current.task.obligations?.find((obligation) => obligation.id === item.id)
              ?.description ?? item.id,
          disposition: item.disposition,
          reason: item.reason,
        })),
      });
    } catch (error) {
      issues.push({ path: row.path, error: message(error) });
    }
  }
  return {
    choices,
    issues,
    truncated: index.truncated || index.records.length > 32,
    blockedReason: null,
    executed: false as const,
  };
}
