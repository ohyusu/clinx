import { lstat, open, realpath } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  sha256,
  withLock,
  writeNew,
} from './files.js';
import { getTeamIdentity, TeamStoreError } from './team-store.js';
import { teamActorSchema, teamUuidSchema } from './schema.js';

import {
  selectedTeamPostgres,
  withTeamPostgres,
  readPostgresTeamRecord,
  createPostgresTeamRecord,
} from './team-postgres.js';

export const PRODUCT_TEAM_ARTIFACT_BYTES = 8 * 1024 * 1024;
const DIRECTORY = '.clinx/team-artifacts';
const maximumRecordBytes = 16 * 1024;
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
const nameSchema = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .refine(
    (value) => !/[\u0000-\u001f\u007f/\\]/.test(value) && !/^\.+$/.test(value),
    'Use a file name without a path or control characters',
  );
const mediaTypeSchema = z
  .string()
  .max(128)
  .regex(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/);
const storedArtifactSchema = z.strictObject({
  id: teamUuidSchema,
  name: nameSchema,
  mediaType: mediaTypeSchema,
  size: z.number().int().min(0).max(PRODUCT_TEAM_ARTIFACT_BYTES),
  sha256: digestSchema,
  createdAt: z.string().datetime(),
  uploadedBy: teamActorSchema,
  preview: z.enum(['text', 'download']),
});
const recordSchema = z.strictObject({
  version: z.literal(1),
  requestId: teamUuidSchema,
  actorId: z.string().min(1).max(96),
  inputDigest: digestSchema,
  artifact: storedArtifactSchema,
});
type ArtifactRecord = z.infer<typeof recordSchema>;
export type ProductTeamArtifact = z.infer<typeof storedArtifactSchema> & {
  href: string;
  contentHref: string;
};
export type ProductTeamArtifactUpload = {
  requestId: string;
  name: string;
  mediaType: string;
  bytes: Buffer;
};

function fail(status: number, code: string, message: string): never {
  throw new TeamStoreError(status, code, message);
}
function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException)?.code;
}
function invalidStore(): never {
  return fail(500, 'invalid_store', 'The shared artifact store needs local inspection before use.');
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  return parsed.success
    ? parsed.data
    : fail(
        400,
        'invalid_request',
        'The artifact metadata is invalid. Use an ordinary file name and media type.',
      );
}
function asView(artifact: ArtifactRecord['artifact']): ProductTeamArtifact {
  return {
    ...artifact,
    href: '/app/team/artifacts/' + artifact.id,
    contentHref: '/api/product/artifacts/' + artifact.id + '/content',
  };
}
function privateMode(info: Stats): void {
  const uid = process.getuid?.();
  if ((info.mode & 0o077) !== 0 || (uid !== undefined && info.uid !== uid)) invalidStore();
}
async function rootOf(directory: string): Promise<string> {
  const path = resolve(directory);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) invalidStore();
  privateMode(info);
  return realpath(path);
}
async function ensureDirectory(root: string, relative: string): Promise<void> {
  if (await selectedTeamPostgres(root)) return;
  const path = await makePrivateDir(root, relative);
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) invalidStore();
  privateMode(info);
}
async function readPrivate(root: string, relative: string, limit: number): Promise<Buffer> {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return readPostgresTeamRecord(root, postgres, relative, limit);
  const path = await boundedPath(root, relative);
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) invalidStore();
  privateMode(info);
  return readBounded(path, limit);
}
async function createArtifactRecord(root: string, relative: string, bytes: Buffer | string) {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return createPostgresTeamRecord(postgres, relative, bytes);
  await writeNew(await boundedPath(root, relative, true), bytes);
}
async function syncArtifactDirectory(root: string, relative: string) {
  if (await selectedTeamPostgres(root)) return;
  await syncDirectory(await boundedPath(root, relative));
}
function decodeRecord(bytes: Buffer, requestId: string): ArtifactRecord {
  try {
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) return invalidStore();
    const parsed = recordSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return invalidStore();
    const value = parsed.data;
    if (
      value.requestId !== requestId ||
      value.artifact.id !== requestId ||
      value.actorId !== value.artifact.uploadedBy.id ||
      value.inputDigest !== inputDigest(value.actorId, value.artifact)
    )
      return invalidStore();
    return value;
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    return invalidStore();
  }
}
function inputDigest(
  actorId: string,
  artifact: Pick<ProductTeamArtifact, 'name' | 'mediaType' | 'size' | 'sha256'>,
): string {
  return sha256(
    canonical({
      actorId,
      name: artifact.name,
      mediaType: artifact.mediaType,
      size: artifact.size,
      sha256: artifact.sha256,
    }),
  );
}
async function optionalRecord(
  root: string,
  directory: 'intents' | 'manifests',
  requestId: string,
): Promise<ArtifactRecord | null> {
  try {
    return decodeRecord(
      await readPrivate(root, `${DIRECTORY}/${directory}/${requestId}.json`, maximumRecordBytes),
      requestId,
    );
  } catch (error) {
    if (code(error) === 'ENOENT') return null;
    if (error instanceof TeamStoreError) throw error;
    return invalidStore();
  }
}
async function verifiedBytes(root: string, record: ArtifactRecord): Promise<Buffer> {
  try {
    const bytes = await readPrivate(
      root,
      `${DIRECTORY}/blobs/${record.artifact.sha256}`,
      PRODUCT_TEAM_ARTIFACT_BYTES,
    );
    if (bytes.length !== record.artifact.size || sha256(bytes) !== record.artifact.sha256)
      return invalidStore();
    return bytes;
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    return invalidStore();
  }
}
async function committed(root: string, requestId: string): Promise<ArtifactRecord | null> {
  const manifest = await optionalRecord(root, 'manifests', requestId);
  if (!manifest) return null;
  const intent = await optionalRecord(root, 'intents', requestId);
  if (!intent || canonical(intent) !== canonical(manifest)) return invalidStore();
  return manifest;
}
async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
function previewKind(name: string, mediaType: string, bytes: Buffer): 'text' | 'download' {
  if (/\.(?:html?|svg|xhtml)$/i.test(name) || /(?:html|svg|xml)/.test(mediaType)) return 'download';
  const textual =
    /\.(?:txt|md|markdown|json|log|csv|diff|patch)$/i.test(name) ||
    ['text/plain', 'text/markdown', 'application/json'].includes(mediaType);
  if (!textual) return 'download';
  const text = bytes.toString('utf8');
  return Buffer.from(text, 'utf8').equals(bytes) &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
    ? 'text'
    : 'download';
}

export async function uploadProductTeamArtifact(
  directory: string,
  credential: string,
  input: ProductTeamArtifactUpload,
): Promise<{ artifact: ProductTeamArtifact; replayed: boolean }> {
  const preflight = await getTeamIdentity(directory, credential);
  if (!['maintainer', 'contributor'].includes(preflight.member.role))
    fail(403, 'forbidden', 'Only maintainers and contributors can upload shared artifacts.');
  const requestId = parse(teamUuidSchema, input.requestId);
  const name = parse(nameSchema, input.name);
  const mediaType = parse(mediaTypeSchema, input.mediaType.trim().toLowerCase());
  if (!Buffer.isBuffer(input.bytes)) fail(400, 'invalid_request', 'Upload binary file bytes.');
  if (input.bytes.length > PRODUCT_TEAM_ARTIFACT_BYTES)
    fail(413, 'too_large', 'A shared artifact may be at most 8 MiB.');
  // Own a byte snapshot; callers cannot change the recorded upload while it is being written.
  const bytes = Buffer.from(input.bytes);
  const digest = sha256(bytes);
  const root = await rootOf(directory);
  await ensureDirectory(root, '.clinx');
  try {
    const postgres = await selectedTeamPostgres(root);
    const action = async () => {
      // Credential changes share this lock; a preflight read is never write authority.
      const { member } = await getTeamIdentity(root, credential);
      if (!['maintainer', 'contributor'].includes(member.role))
        fail(403, 'forbidden', 'Only maintainers and contributors can upload shared artifacts.');
      for (const relative of [
        DIRECTORY,
        `${DIRECTORY}/intents`,
        `${DIRECTORY}/manifests`,
        `${DIRECTORY}/blobs`,
      ])
        await ensureDirectory(root, relative);
      const actor = { id: member.id, name: member.name, role: member.role };
      const expectedInput = inputDigest(actor.id, {
        name,
        mediaType,
        size: bytes.length,
        sha256: digest,
      });
      const existing = await optionalRecord(root, 'intents', requestId);
      if (existing && (existing.actorId !== actor.id || existing.inputDigest !== expectedInput))
        fail(
          409,
          'conflict',
          'This request ID belongs to a different upload. Reconcile its original result first.',
        );
      const record: ArtifactRecord = existing ?? {
        version: 1,
        requestId,
        actorId: actor.id,
        inputDigest: expectedInput,
        artifact: {
          id: requestId,
          name,
          mediaType,
          size: bytes.length,
          sha256: digest,
          createdAt: new Date().toISOString(),
          uploadedBy: actor,
          preview: previewKind(name, mediaType, bytes),
        },
      };
      const saved = await committed(root, requestId);
      if (saved) {
        await verifiedBytes(root, saved);
        return { artifact: asView(saved.artifact), replayed: true };
      }
      if (!existing) {
        await createArtifactRecord(
          root,
          `${DIRECTORY}/intents/${requestId}.json`,
          JSON.stringify(record),
        );
        await syncArtifactDirectory(root, `${DIRECTORY}/intents`);
      }
      try {
        await createArtifactRecord(root, `${DIRECTORY}/blobs/${digest}`, bytes);
        await syncArtifactDirectory(root, `${DIRECTORY}/blobs`);
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
      }
      await verifiedBytes(root, record);
      // This immutable manifest is the commit point. Intent or orphan bytes are not visible artifacts.
      await createArtifactRecord(
        root,
        `${DIRECTORY}/manifests/${requestId}.json`,
        JSON.stringify(record),
      );
      await syncArtifactDirectory(root, `${DIRECTORY}/manifests`);
      return { artifact: asView(record.artifact), replayed: false };
    };
    return await (postgres ? withTeamPostgres(root, postgres, action) : withLock(root, action));
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    if (error instanceof Error && error.message.startsWith('Another clinx writer holds'))
      fail(423, 'busy', 'Another team writer is active. Reconcile the upload before retrying.');
    return invalidStore();
  }
}

/** Validate committed artifact records and bytes; reserved intents may not yet
 * have bytes. Preserve that uncertainty rather than creating a manifest. */
export async function auditTeamBackupArtifacts(root: string, files: readonly string[]) {
  const intents = files.filter((file) => file.startsWith(DIRECTORY + '/intents/'));
  const manifests = new Set(files.filter((file) => file.startsWith(DIRECTORY + '/manifests/')));
  const blobs = files.filter((file) => file.startsWith(DIRECTORY + '/blobs/'));
  let published = 0,
    reserved = 0;
  for (const file of intents) {
    const requestId = teamUuidSchema.parse(file.slice((DIRECTORY + '/intents/').length, -5));
    const intent = await optionalRecord(root, 'intents', requestId);
    if (!intent) return invalidStore();
    const saved = await committed(root, requestId);
    if (saved) {
      await verifiedBytes(root, saved);
      published++;
      manifests.delete(DIRECTORY + '/manifests/' + requestId + '.json');
    } else reserved++;
  }
  if (manifests.size) return invalidStore();
  // Even orphan blobs retain their exact content-addressed identity.
  for (const file of blobs) {
    const digest = file.slice((DIRECTORY + '/blobs/').length);
    if (sha256(await readPrivate(root, file, PRODUCT_TEAM_ARTIFACT_BYTES)) !== digest)
      return invalidStore();
  }
  return { published, reserved, blobs: blobs.length };
}

export async function readProductTeamArtifact(
  directory: string,
  credential: string,
  id: string,
): Promise<{ artifact: ProductTeamArtifact; bytes: Buffer }> {
  await getTeamIdentity(directory, credential);
  const requestId = parse(teamUuidSchema, id);
  const root = await rootOf(directory);
  const record = await committed(root, requestId);
  if (!record)
    fail(404, 'not_found', 'The shared artifact has not been committed or does not exist.');
  const bytes = await verifiedBytes(root, record);
  return { artifact: asView(record.artifact), bytes };
}
export async function getProductTeamArtifactReceipt(
  directory: string,
  credential: string,
  id: string,
): Promise<
  { state: 'not_committed' } | { state: 'committed'; artifact: ProductTeamArtifact; replayed: true }
> {
  const { member } = await getTeamIdentity(directory, credential);
  const requestId = parse(teamUuidSchema, id);
  const root = await rootOf(directory);
  const intent = await optionalRecord(root, 'intents', requestId);
  if (!intent) fail(404, 'not_found', 'No upload receipt is available for this request.');
  if (intent.actorId !== member.id && member.role !== 'maintainer')
    fail(403, 'forbidden', 'Only the uploader or a maintainer can reconcile this upload.');
  const record = await committed(root, requestId);
  if (!record) return { state: 'not_committed' };
  await verifiedBytes(root, record);
  return { state: 'committed', artifact: asView(record.artifact), replayed: true };
}
