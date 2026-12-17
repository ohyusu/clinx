import { lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, resolve } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, withLock, writeNew } from './files.js';
import { teamMemberViewSchema, teamWorkspaceSchema } from './schema.js';
import {
  addTeamMember,
  getTeamIdentity,
  initTeamStore,
  listTeamMembers,
  rotateTeamMemberCredential,
  TeamStoreError,
} from './team-store.js';
import {
  listTeamConnections,
  openTeamClient,
  previewTeamConnection,
  readTeamConnection,
  saveTeamConnection,
  type TeamConnection,
} from './team-client.js';
import { originOf, readCredential } from './team-share.js';
import { startTeamServer } from './team-server.js';

const DIRECTORY = '.clinx/product-teams';
const uuid = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase(), 'Use a lowercase request ID.');
const label = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const createSchema = z.strictObject({ requestId: uuid, name: label, memberName: label });
const connectSchema = z.strictObject({
  requestId: uuid,
  name: label,
  origin: z.string().max(2048),
  credential: hash,
  allowLoopback: z.boolean().default(false),
});
const saveSchema = z.strictObject({ requestId: uuid, expectedPreviewDigest: hash });
const intentSchema = z.strictObject({
  format: z.literal(1),
  requestId: uuid,
  operation: z.enum(['create', 'connect', 'credentials']),
  connectionId: uuid.optional(),
  inputDigest: hash,
  name: label,
  memberName: label.optional(),
  origin: z.string().optional(),
  allowLoopback: z.boolean().optional(),
  createdAt: z.string().datetime(),
});
type Intent = z.infer<typeof intentSchema>;
const previewSchema = z.strictObject({
  format: z.literal(1),
  requestId: uuid,
  expectedPreviewDigest: hash,
  identity: z
    .strictObject({ workspace: teamWorkspaceSchema, member: teamMemberViewSchema })
    .optional(),
  input: z.strictObject({
    id: uuid,
    name: label,
    origin: z.string(),
    credentialFile: z.string(),
    allowLoopback: z.boolean(),
  }),
});
const cancellationSchema = z.strictObject({
  format: z.literal(1),
  requestId: uuid,
  operation: z.enum(['connect', 'credentials']),
  connectionId: uuid.optional(),
  createdAt: z.string().datetime(),
});
const cancelInputSchema = cancellationSchema.pick({ operation: true, connectionId: true });
const credentialInputSchema = z.strictObject({
  requestId: uuid,
  expectedConnectionDigest: hash,
  credential: hash,
});
const credentialPreviewSchema = z.strictObject({
  format: z.literal(1),
  requestId: uuid,
  connectionId: uuid,
  connectionDigest: hash,
  previousCredentialDigest: hash,
  credentialDigest: hash,
  identity: z.strictObject({ workspace: teamWorkspaceSchema, member: teamMemberViewSchema }),
  expectedPreviewDigest: hash,
});
const credentialAttemptSchema = credentialPreviewSchema.pick({
  format: true,
  requestId: true,
  connectionId: true,
  connectionDigest: true,
  expectedPreviewDigest: true,
});
const credentialReceiptSchema = z.strictObject({
  format: z.literal(1),
  requestId: uuid,
  connectionId: uuid,
  connectionDigest: hash,
  expectedPreviewDigest: hash,
  identity: z.strictObject({ workspace: teamWorkspaceSchema, member: teamMemberViewSchema }),
  savedAt: z.string().datetime(),
});
const serviceSchema = z.strictObject({
  format: z.literal(1),
  connectionId: uuid,
  workspaceId: uuid,
  port: z.number().int().min(1).max(65535),
});
type TeamService = Awaited<ReturnType<typeof startTeamServer>>;
export type ProductTeamRuntime = {
  root: string;
  locale: 'en' | 'zh-CN';
  services: Map<string, TeamService>;
  closed: boolean;
};
export function createProductTeamRuntime(
  root: string,
  options: { locale?: 'en' | 'zh-CN' } = {},
): ProductTeamRuntime {
  return {
    root: resolve(root),
    locale: options.locale ?? 'zh-CN',
    services: new Map(),
    closed: false,
  };
}
export async function closeProductTeamRuntime(runtime: ProductTeamRuntime): Promise<void> {
  runtime.closed = true;
  const results = await Promise.allSettled(
    [...runtime.services.values()].map((server) => server.close()),
  );
  runtime.services.clear();
  const failure = results.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
}
function fail(status: number, code: string, message: string): never {
  throw new TeamStoreError(status, code, message);
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    fail(400, 'invalid_request', 'Use the requested team fields and a canonical request ID.');
  return result.data;
}
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';
function privateMode(info: Awaited<ReturnType<typeof lstat>>) {
  if (Number(info.mode) & 0o077 || (process.getuid && Number(info.uid) !== process.getuid()))
    fail(
      500,
      'unsafe_directory',
      'Team credentials and setup records require a private directory owned by this user.',
    );
}
async function sync(path: string) {
  const file = await open(path, 'r');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
}
async function ensureDirectory(root: string, relative: string) {
  const path = await boundedPath(root, relative, true);
  try {
    await mkdir(path, { mode: 0o700 });
    await sync(dirname(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const info = await lstat(await boundedPath(root, relative));
  if (!info.isDirectory() || info.isSymbolicLink())
    fail(500, 'invalid_store', 'The team setup directory is not valid.');
  if (relative === '.clinx') {
    if (Number(info.mode) & 0o022 || (process.getuid && Number(info.uid) !== process.getuid()))
      fail(
        500,
        'unsafe_directory',
        'The workspace metadata directory must be owned and not writable by others.',
      );
  } else privateMode(info);
  return path;
}
async function ensure(runtime: ProductTeamRuntime) {
  if (runtime.closed) fail(503, 'closed', 'This workspace has closed.');
  const info = await lstat(runtime.root);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    Number(info.mode) & 0o022 ||
    (process.getuid && Number(info.uid) !== process.getuid())
  )
    fail(
      500,
      'unsafe_directory',
      'Use an owned local directory without group or public write access.',
    );
  const root = await realpath(runtime.root);
  for (const path of [
    '.clinx',
    DIRECTORY,
    ...['requests', 'previews', 'credentials', 'stores', 'services', '.clinx'].map(
      (name) => DIRECTORY + '/' + name,
    ),
  ])
    await ensureDirectory(root, path);
  return root;
}
async function optional<T>(
  runtime: ProductTeamRuntime,
  relative: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  try {
    const path = await boundedPath(runtime.root, DIRECTORY + '/' + relative);
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink())
      fail(500, 'invalid_store', 'A team setup record is not a private file.');
    privateMode(info);
    const bytes = await readBounded(path, 2 * 1024 * 1024);
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      return fail(500, 'invalid_store', 'A team setup record is damaged.');
    }
    const result = schema.safeParse(value);
    if (!result.success) fail(500, 'invalid_store', 'A team setup record is invalid.');
    return result.data;
  } catch (error) {
    if (absent(error)) return undefined;
    throw error;
  }
}
async function put(runtime: ProductTeamRuntime, relative: string, value: unknown) {
  const path = await boundedPath(runtime.root, DIRECTORY + '/' + relative, true);
  await writeNew(path, JSON.stringify(value) + '\n');
  await sync(dirname(path));
}
function secretPath(requestId: string) {
  return DIRECTORY + '/credentials/' + requestId + '.credential';
}
async function putSecret(runtime: ProductTeamRuntime, requestId: string, credential: string) {
  const path = await boundedPath(runtime.root, secretPath(requestId), true);
  try {
    const existing = await readCredential(runtime.root, path);
    if (existing !== credential)
      fail(409, 'request_conflict', 'This request already records a different credential.');
  } catch (error) {
    if (!absent(error)) throw error;
    await writeNew(path, credential + '\n');
    await sync(dirname(path));
  }
}
async function intentFor(runtime: ProductTeamRuntime, requestId: string) {
  return optional(runtime, 'requests/' + requestId + '.json', intentSchema);
}
async function cancelledRequest(runtime: ProductTeamRuntime, requestId: string) {
  return optional(runtime, 'requests/' + requestId + '.cancelled.json', cancellationSchema);
}
async function assertNotCancelled(runtime: ProductTeamRuntime, requestId: string) {
  if (await cancelledRequest(runtime, requestId))
    fail(
      409,
      'request_cancelled',
      'This connection review was cancelled. Keep its result and start a new explicit review.',
    );
}
async function saveIntent(runtime: ProductTeamRuntime, value: Intent) {
  await assertNotCancelled(runtime, value.requestId);
  const saved = await intentFor(runtime, value.requestId);
  if (saved) {
    if (saved.inputDigest !== value.inputDigest || saved.operation !== value.operation)
      fail(409, 'request_conflict', 'This request ID is bound to a different team setup.');
    return saved;
  }
  await put(runtime, 'requests/' + value.requestId + '.json', value);
  return value;
}
async function locked<T>(runtime: ProductTeamRuntime, action: () => Promise<T>) {
  const root = await ensure(runtime);
  try {
    return await withLock(await boundedPath(root, DIRECTORY), action);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Another clinx writer holds'))
      fail(423, 'busy', 'Another team setup is in progress. Inspect this request before retrying.');
    throw error;
  }
}
function publicConnection(record: TeamConnection, managed: boolean, runtime: ProductTeamRuntime) {
  return {
    id: record.id,
    digest: record.digest,
    name: record.name,
    origin: record.origin,
    workspace: record.identity.workspace,
    member: record.identity.member,
    managed,
    running: managed ? runtime.services.has(record.id) : null,
    createdAt: record.createdAt,
  };
}
async function committed(
  runtime: ProductTeamRuntime,
  intent: Intent,
): Promise<TeamConnection | undefined> {
  let record: TeamConnection;
  try {
    record = await readTeamConnection(runtime.root, intent.requestId);
  } catch (error) {
    if (absent(error)) return undefined;
    throw error;
  }
  const preview = await optional(runtime, 'previews/' + intent.requestId + '.json', previewSchema);
  if (
    !preview ||
    record.previewDigest !== preview.expectedPreviewDigest ||
    record.name !== intent.name
  )
    fail(500, 'invalid_store', 'The saved connection does not match the reviewed team setup.');
  return record;
}
async function savePreview(
  runtime: ProductTeamRuntime,
  requestId: string,
  input: z.infer<typeof previewSchema>['input'],
) {
  const existing = await optional(runtime, 'previews/' + requestId + '.json', previewSchema);
  if (existing) {
    if (canonical(existing.input) !== canonical(input))
      fail(409, 'request_conflict', 'The team connection changed during setup.');
    return existing;
  }
  const preview = await previewTeamConnection(runtime.root, input);
  const value = {
    format: 1 as const,
    requestId,
    expectedPreviewDigest: preview.digest,
    input: preview.input,
    identity: preview.record.identity,
  };
  await put(runtime, 'previews/' + requestId + '.json', value);
  return value;
}
async function startManaged(runtime: ProductTeamRuntime, id: string, workspaceId?: string) {
  const existing = runtime.services.get(id);
  const saved = await optional(runtime, 'services/' + id + '.json', serviceSchema);
  if (existing) {
    if (!saved) {
      if (!workspaceId) return fail(500, 'invalid_store', 'The managed team identity is missing.');
      await put(runtime, 'services/' + id + '.json', {
        format: 1,
        connectionId: id,
        workspaceId,
        port: existing.port,
      });
    } else if (saved.port !== existing.port || (workspaceId && saved.workspaceId !== workspaceId))
      fail(500, 'invalid_store', 'The running team service differs from its saved identity.');
    return existing;
  }
  if (workspaceId && saved && saved.workspaceId !== workspaceId)
    fail(500, 'invalid_store', 'The managed team identity changed.');
  const directory = await boundedPath(runtime.root, DIRECTORY + '/stores/' + id);
  let server: TeamService;
  try {
    server = await startTeamServer(directory, {
      ...(saved ? { port: saved.port } : {}),
      locale: runtime.locale,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE')
      fail(
        409,
        'port_in_use',
        'The saved local team address is already in use. Keep its identity and close the other listener before reopening.',
      );
    throw error;
  }
  runtime.services.set(id, server);
  if (!saved) {
    if (!workspaceId) {
      await server.close();
      runtime.services.delete(id);
      return fail(500, 'invalid_store', 'The managed team identity is missing.');
    }
    await put(runtime, 'services/' + id + '.json', {
      format: 1,
      connectionId: id,
      workspaceId,
      port: server.port,
    });
  }
  return server;
}
async function openConnection(
  runtime: ProductTeamRuntime,
  record: TeamConnection,
  managed: boolean,
) {
  if (managed) {
    const server = await startManaged(runtime, record.id, record.target.teamId);
    if (server.origin !== record.origin)
      fail(409, 'identity_changed', 'The managed team address differs from the saved connection.');
    const credential = await readCredential(runtime.root, record.credentialFile);
    const identity = await getTeamIdentity(
      await boundedPath(runtime.root, DIRECTORY + '/stores/' + record.id),
      credential,
    );
    if (
      identity.workspace.id !== record.target.teamId ||
      identity.member.id !== record.target.memberId
    )
      fail(
        409,
        'identity_changed',
        'The current credential belongs to a different team or member.',
      );
    return server.createBrowserSession(credential);
  }
  const client = await openTeamClient(runtime.root, record.id);
  const value = await client.post('/api/team/browser-session', {});
  const parsed = z
    .strictObject({ href: z.string().max(4096), expiresAt: z.string().datetime() })
    .safeParse(value);
  if (!parsed.success)
    fail(502, 'invalid_response', 'The team service did not provide a valid browser handoff.');
  const target = new URL(parsed.data.href);
  if (
    target.origin !== record.origin ||
    target.pathname !== '/session' ||
    target.hash ||
    [...target.searchParams].length !== 1 ||
    !/^[a-f0-9]{64}$/.test(target.searchParams.get('ticket') ?? '')
  )
    fail(
      502,
      'invalid_response',
      'The team service returned a browser handoff for a different destination.',
    );
  return parsed.data;
}
export async function listProductTeams(runtime: ProductTeamRuntime, allowWrites = true) {
  const listing = await listTeamConnections(runtime.root);
  const connections = [];
  for (const record of listing.records) {
    const intent = await intentFor(runtime, record.id);
    connections.push(publicConnection(record, intent?.operation === 'create', runtime));
  }
  return {
    connections,
    capabilities: { canManage: allowWrites && !runtime.closed },
    issues: listing.issues.length,
    truncated: listing.truncated,
  };
}
export async function createProductTeam(runtime: ProductTeamRuntime, value: unknown) {
  const given = parse(createSchema, value);
  return locked(runtime, async () => {
    const intent = await saveIntent(runtime, {
      format: 1,
      requestId: given.requestId,
      operation: 'create',
      inputDigest: sha256(canonical(given)),
      name: given.name,
      memberName: given.memberName,
      createdAt: new Date().toISOString(),
    });
    let record = await committed(runtime, intent);
    const replayed = Boolean(record);
    if (!record) {
      const directory = await ensureDirectory(
        runtime.root,
        DIRECTORY + '/stores/' + given.requestId,
      );
      const workspace = await initTeamStore(directory, { name: given.name });
      let credential: string;
      try {
        credential = await readCredential(runtime.root, secretPath(given.requestId));
      } catch (error) {
        if (!absent(error)) throw error;
        const members = await listTeamMembers(directory);
        if (
          members.length > 1 ||
          (members.length === 1 && (members[0]!.id !== 'owner' || members[0]!.status !== 'active'))
        )
          fail(
            409,
            'setup_conflict',
            'This team already has independent members; inspect its original setup before changing credentials.',
          );
        const issued = members.length
          ? await rotateTeamMemberCredential(directory, 'owner')
          : await addTeamMember(directory, {
              id: 'owner',
              name: given.memberName,
              role: 'maintainer',
            });
        credential = issued.credential;
        await putSecret(runtime, given.requestId, credential);
      }
      const identity = await getTeamIdentity(directory, credential);
      if (
        identity.member.id !== 'owner' ||
        identity.member.role !== 'maintainer' ||
        identity.workspace.id !== workspace.id
      )
        fail(
          409,
          'identity_changed',
          'The first member credential does not match this managed team.',
        );
      const server = await startManaged(runtime, given.requestId, workspace.id);
      const preview = await savePreview(runtime, given.requestId, {
        id: given.requestId,
        name: given.name,
        origin: server.origin,
        credentialFile: resolve(runtime.root, secretPath(given.requestId)),
        allowLoopback: true,
      });
      record = (
        await saveTeamConnection(runtime.root, preview.input, preview.expectedPreviewDigest)
      ).record;
    }
    const open = await openConnection(runtime, record, true);
    return {
      created: {
        connection: publicConnection(record, true, runtime),
        workspace: record.identity.workspace,
      },
      open,
      replayed,
    };
  });
}
export async function previewProductTeamConnection(runtime: ProductTeamRuntime, value: unknown) {
  const given = parse(connectSchema, value);
  let origin: string;
  try {
    origin = originOf(given.origin, given.allowLoopback);
  } catch {
    return fail(
      400,
      'invalid_request',
      'Use an HTTPS team origin; local HTTP requires explicit loopback access.',
    );
  }
  return locked(runtime, async () => {
    const intent = await saveIntent(runtime, {
      format: 1,
      requestId: given.requestId,
      operation: 'connect',
      inputDigest: sha256(canonical({ ...given, origin })),
      name: given.name,
      origin,
      allowLoopback: given.allowLoopback,
      createdAt: new Date().toISOString(),
    });
    await putSecret(runtime, given.requestId, given.credential);
    const saved = await optional(runtime, 'previews/' + given.requestId + '.json', previewSchema);
    const preview = await savePreview(runtime, given.requestId, {
      id: given.requestId,
      name: given.name,
      origin,
      credentialFile: resolve(runtime.root, secretPath(given.requestId)),
      allowLoopback: given.allowLoopback,
    });
    const observed = await previewTeamConnection(runtime.root, preview.input);
    if (observed.digest !== preview.expectedPreviewDigest)
      fail(
        409,
        'identity_changed',
        'The team identity changed since this connection was reviewed. Start a new review.',
      );
    const current = await committed(runtime, intent);
    return {
      requestId: given.requestId,
      expectedPreviewDigest: preview.expectedPreviewDigest,
      replayed: Boolean(saved),
      connection: current
        ? publicConnection(current, false, runtime)
        : {
            id: given.requestId,
            name: given.name,
            origin,
            workspace: observed.record.identity.workspace,
            member: observed.record.identity.member,
            managed: false,
            running: null,
            createdAt: intent.createdAt,
          },
    };
  });
}
export async function saveProductTeamConnection(runtime: ProductTeamRuntime, value: unknown) {
  const given = parse(saveSchema, value);
  return locked(runtime, async () => {
    await assertNotCancelled(runtime, given.requestId);
    const intent = await intentFor(runtime, given.requestId);
    const preview = await optional(runtime, 'previews/' + given.requestId + '.json', previewSchema);
    if (intent?.operation !== 'connect' || !preview)
      fail(404, 'not_found', 'Review this team connection before saving it.');
    if (preview.expectedPreviewDigest !== given.expectedPreviewDigest)
      fail(
        409,
        'conflict',
        'The connection review changed. Keep the original request and inspect it.',
      );
    const result = await saveTeamConnection(
      runtime.root,
      preview.input,
      given.expectedPreviewDigest,
    );
    return {
      connection: publicConnection(result.record, false, runtime),
      workspace: result.record.identity.workspace,
      replayed: result.alreadyRecorded,
    };
  });
}

function credentialPreviewPath(requestId: string) {
  return 'previews/' + requestId + '.credentials.json';
}
function credentialReceiptPath(requestId: string) {
  return 'requests/' + requestId + '.credentials-saved.json';
}
async function credentialConnection(
  runtime: ProductTeamRuntime,
  connectionId: string,
  digest: string,
) {
  const record = await readTeamConnection(runtime.root, connectionId);
  if (record.digest !== digest)
    fail(
      409,
      'connection_changed',
      'The saved connection changed. Read its current identity before reviewing credentials.',
    );
  return record;
}
function sameCredentialIdentity(
  record: TeamConnection,
  identity: z.infer<typeof credentialPreviewSchema>['identity'],
) {
  if (
    identity.workspace.id !== record.target.teamId ||
    identity.member.id !== record.target.memberId ||
    identity.member.status !== 'active'
  )
    fail(
      409,
      'identity_changed',
      'The new credential must belong to the same active member of the same team.',
    );
}
async function credentialResult(
  runtime: ProductTeamRuntime,
  receipt: z.infer<typeof credentialReceiptSchema>,
) {
  const record = await credentialConnection(
    runtime,
    receipt.connectionId,
    receipt.connectionDigest,
  );
  const managed = (await intentFor(runtime, record.id))?.operation === 'create';
  return {
    connection: {
      ...publicConnection(record, managed, runtime),
      workspace: receipt.identity.workspace,
      member: receipt.identity.member,
    },
    workspace: receipt.identity.workspace,
    replayed: true,
  };
}
async function inspectCredentialRequest(runtime: ProductTeamRuntime, intent: Intent) {
  if (!intent.connectionId)
    fail(500, 'invalid_store', 'The credential review has no saved connection identity.');
  const receipt = await optional(
    runtime,
    credentialReceiptPath(intent.requestId),
    credentialReceiptSchema,
  );
  if (receipt)
    return {
      state: 'committed' as const,
      requestId: intent.requestId,
      operation: 'credentials' as const,
      result: await credentialResult(runtime, receipt),
    };
  const preview = await optional(
    runtime,
    credentialPreviewPath(intent.requestId),
    credentialPreviewSchema,
  );
  if (!preview)
    return {
      state: 'not_committed' as const,
      requestId: intent.requestId,
      operation: 'credentials' as const,
      connectionId: intent.connectionId,
    };
  const record = await credentialConnection(
    runtime,
    preview.connectionId,
    preview.connectionDigest,
  );
  const managed = (await intentFor(runtime, record.id))?.operation === 'create';
  return {
    state: 'previewed' as const,
    requestId: intent.requestId,
    operation: 'credentials' as const,
    expectedPreviewDigest: preview.expectedPreviewDigest,
    connection: {
      ...publicConnection(record, managed, runtime),
      workspace: preview.identity.workspace,
      member: preview.identity.member,
    },
  };
}
export async function previewProductTeamCredential(
  runtime: ProductTeamRuntime,
  connectionId: string,
  value: unknown,
) {
  parse(uuid, connectionId);
  const given = parse(credentialInputSchema, value);
  return locked(runtime, async () => {
    const record = await credentialConnection(
      runtime,
      connectionId,
      given.expectedConnectionDigest,
    );
    await saveIntent(runtime, {
      format: 1,
      requestId: given.requestId,
      operation: 'credentials',
      connectionId,
      inputDigest: sha256(canonical({ connectionId, ...given })),
      name: record.name,
      origin: record.origin,
      createdAt: new Date().toISOString(),
    });
    await putSecret(runtime, given.requestId, given.credential);
    let saved = await optional(
      runtime,
      credentialPreviewPath(given.requestId),
      credentialPreviewSchema,
    );
    const candidate = await previewTeamConnection(runtime.root, {
      id: record.id,
      name: record.name,
      origin: record.origin,
      credentialFile: resolve(runtime.root, secretPath(given.requestId)),
      allowLoopback: record.allowLoopback,
    });
    sameCredentialIdentity(record, candidate.record.identity);
    if (!saved) {
      const snapshot = {
        format: 1 as const,
        requestId: given.requestId,
        connectionId,
        connectionDigest: record.digest,
        previousCredentialDigest: sha256(await readCredential(runtime.root, record.credentialFile)),
        credentialDigest: sha256(given.credential),
        identity: candidate.record.identity,
      };
      saved = { ...snapshot, expectedPreviewDigest: sha256(canonical(snapshot)) };
      await put(runtime, credentialPreviewPath(given.requestId), saved);
    }
    return {
      requestId: given.requestId,
      operation: 'credentials' as const,
      expectedPreviewDigest: saved.expectedPreviewDigest,
      connection: {
        ...publicConnection(
          record,
          (await intentFor(runtime, record.id))?.operation === 'create',
          runtime,
        ),
        workspace: candidate.record.identity.workspace,
        member: candidate.record.identity.member,
      },
    };
  });
}
export async function saveProductTeamCredential(
  runtime: ProductTeamRuntime,
  connectionId: string,
  value: unknown,
) {
  parse(uuid, connectionId);
  const given = parse(saveSchema, value);
  return locked(runtime, async () => {
    await assertNotCancelled(runtime, given.requestId);
    const intent = await intentFor(runtime, given.requestId);
    const preview = await optional(
      runtime,
      credentialPreviewPath(given.requestId),
      credentialPreviewSchema,
    );
    if (
      intent?.operation !== 'credentials' ||
      intent.connectionId !== connectionId ||
      !preview ||
      preview.connectionId !== connectionId
    )
      fail(404, 'not_found', 'Review credentials for this exact saved connection first.');
    if (preview.expectedPreviewDigest !== given.expectedPreviewDigest)
      fail(409, 'conflict', 'The credential review does not match this confirmation.');
    const existing = await optional(
      runtime,
      credentialReceiptPath(given.requestId),
      credentialReceiptSchema,
    );
    if (existing)
      return { requestId: given.requestId, ...(await credentialResult(runtime, existing)) };
    const record = await credentialConnection(runtime, connectionId, preview.connectionDigest);
    const candidateCredential = await readCredential(runtime.root, secretPath(given.requestId));
    if (sha256(candidateCredential) !== preview.credentialDigest)
      fail(
        500,
        'invalid_store',
        'The privately retained credential differs from its reviewed digest.',
      );
    const candidate = await previewTeamConnection(runtime.root, {
      id: record.id,
      name: record.name,
      origin: record.origin,
      credentialFile: resolve(runtime.root, secretPath(given.requestId)),
      allowLoopback: record.allowLoopback,
    });
    sameCredentialIdentity(record, candidate.record.identity);
    if (
      candidate.record.identity.member.credentialVersion !==
      preview.identity.member.credentialVersion
    )
      fail(409, 'identity_changed', 'The reviewed credential version is no longer current.');
    const currentDigest = sha256(await readCredential(runtime.root, record.credentialFile));
    if (
      currentDigest !== preview.credentialDigest &&
      currentDigest !== preview.previousCredentialDigest
    )
      fail(
        409,
        'credential_changed',
        'Another update changed the saved credential. Keep the original request for inspection.',
      );
    // Persist this exact attempt before either publishing bytes or retaining a receipt.
    // Later file contents cannot prove that an earlier attempt never wrote them.
    const attempt = {
      format: 1 as const,
      requestId: given.requestId,
      connectionId,
      connectionDigest: record.digest,
      expectedPreviewDigest: given.expectedPreviewDigest,
    };
    const attemptPath = 'requests/' + given.requestId + '.credentials-attempt.json';
    const retainedAttempt = await optional(runtime, attemptPath, credentialAttemptSchema);
    if (retainedAttempt) {
      if (canonical(retainedAttempt) !== canonical(attempt))
        fail(
          500,
          'invalid_store',
          'The retained credential attempt belongs to different reviewed input.',
        );
    } else await put(runtime, attemptPath, attempt);
    if (currentDigest !== preview.credentialDigest) {
      const absolute = resolve(runtime.root, record.credentialFile);
      const parent = await realpath(dirname(absolute));
      const path = await boundedPath(parent, basename(absolute));
      const info = await lstat(path);
      if (!info.isFile() || info.isSymbolicLink())
        fail(500, 'invalid_store', 'The saved credential is not a regular file.');
      privateMode(info);
      const temporary = await boundedPath(
        parent,
        '.clinx-credential-' + randomUUID() + '.tmp',
        true,
      );
      try {
        await writeNew(temporary, candidateCredential + '\n');
        const latest = await lstat(path);
        if (
          latest.dev !== info.dev ||
          latest.ino !== info.ino ||
          latest.mode !== info.mode ||
          latest.uid !== info.uid ||
          latest.gid !== info.gid ||
          sha256(await readCredential(runtime.root, record.credentialFile)) !==
            preview.previousCredentialDigest
        )
          fail(
            409,
            'credential_changed',
            'Another update changed the saved credential before publication.',
          );
        await rename(temporary, path);
        await sync(parent);
      } finally {
        try {
          await unlink(temporary);
        } catch (error) {
          if (!absent(error)) throw error;
        }
      }
    }
    const receipt = {
      format: 1 as const,
      requestId: given.requestId,
      connectionId,
      connectionDigest: record.digest,
      expectedPreviewDigest: given.expectedPreviewDigest,
      identity: candidate.record.identity,
      savedAt: new Date().toISOString(),
    };
    await put(runtime, credentialReceiptPath(given.requestId), receipt);
    return {
      requestId: given.requestId,
      ...(await credentialResult(runtime, receipt)),
      replayed: false,
    };
  });
}
export async function cancelProductTeamRequest(
  runtime: ProductTeamRuntime,
  requestId: string,
  value: unknown,
) {
  parse(uuid, requestId);
  const input = parse(cancelInputSchema, value);
  if ((input.operation === 'credentials') !== Boolean(input.connectionId))
    fail(
      400,
      'invalid_request',
      'Credential cancellation requires its exact connection; joining does not.',
    );
  return locked(runtime, async () => {
    const cancelled = await cancelledRequest(runtime, requestId);
    if (cancelled) {
      if (cancelled.operation !== input.operation || cancelled.connectionId !== input.connectionId)
        fail(409, 'request_conflict', 'The cancellation belongs to a different operation.');
      return { state: 'cancelled' as const, requestId, ...input, replayed: true };
    }
    const intent = await intentFor(runtime, requestId);
    if (intent) {
      if (intent.operation !== input.operation || intent.connectionId !== input.connectionId)
        fail(409, 'request_conflict', 'Only the original connection review can be cancelled.');
      if (intent.operation === 'credentials') {
        const receipt = await optional(
          runtime,
          credentialReceiptPath(requestId),
          credentialReceiptSchema,
        );
        if (receipt)
          return {
            state: 'committed' as const,
            requestId,
            operation: input.operation,
            result: await credentialResult(runtime, receipt),
          };
        const preview = await optional(
          runtime,
          credentialPreviewPath(requestId),
          credentialPreviewSchema,
        );
        const attempt = await optional(
          runtime,
          'requests/' + requestId + '.credentials-attempt.json',
          credentialAttemptSchema,
        );
        if (attempt)
          fail(
            409,
            'credential_unknown',
            'This credential save already began. Inspect or continue its original confirmation; it cannot be declared unsent.',
          );
        if (preview) {
          const record = await credentialConnection(
            runtime,
            preview.connectionId,
            preview.connectionDigest,
          );
          if (
            sha256(await readCredential(runtime.root, record.credentialFile)) !==
            preview.previousCredentialDigest
          )
            fail(
              409,
              'credential_changed',
              'The saved credential changed after this review. Preserve the original request; current bytes do not prove its past outcome.',
            );
        }
      } else {
        const record = await committed(runtime, intent);
        if (record)
          return {
            state: 'committed' as const,
            requestId,
            operation: input.operation,
            result: {
              connection: publicConnection(record, false, runtime),
              workspace: record.identity.workspace,
              replayed: true,
            },
          };
      }
    }
    await put(runtime, 'requests/' + requestId + '.cancelled.json', {
      format: 1,
      requestId,
      ...input,
      createdAt: new Date().toISOString(),
    });
    return { state: 'cancelled' as const, requestId, ...input, replayed: false };
  });
}
export async function inspectProductTeamRequest(runtime: ProductTeamRuntime, requestId: string) {
  parse(uuid, requestId);
  const cancelled = await cancelledRequest(runtime, requestId);
  if (cancelled)
    return {
      state: 'cancelled' as const,
      requestId,
      operation: cancelled.operation,
      connectionId: cancelled.connectionId,
    };
  const intent = await intentFor(runtime, requestId);
  if (!intent) return fail(404, 'not_found', 'No team setup was saved for this request.');
  if (intent.operation === 'credentials') return inspectCredentialRequest(runtime, intent);
  const record = await committed(runtime, intent);
  if (!record) {
    const preview = await optional(runtime, 'previews/' + requestId + '.json', previewSchema);
    if (intent.operation === 'connect' && preview) {
      let identity = preview.identity;
      if (!identity) {
        const current = await previewTeamConnection(runtime.root, preview.input);
        if (current.digest !== preview.expectedPreviewDigest)
          fail(409, 'identity_changed', 'The team identity changed since this saved preview.');
        identity = current.record.identity;
      }
      return {
        state: 'previewed' as const,
        requestId,
        expectedPreviewDigest: preview.expectedPreviewDigest,
        connection: {
          id: requestId,
          name: intent.name,
          origin: preview.input.origin,
          workspace: identity.workspace,
          member: identity.member,
          managed: false,
          running: null,
          createdAt: intent.createdAt,
        },
      };
    }
    return { state: 'not_committed' as const, requestId, operation: intent.operation };
  }
  return {
    state: 'committed' as const,
    requestId,
    operation: intent.operation,
    result: {
      connection: publicConnection(record, intent.operation === 'create', runtime),
      workspace: record.identity.workspace,
      replayed: true,
    },
  };
}
export async function openProductTeam(runtime: ProductTeamRuntime, connectionId: string) {
  parse(uuid, connectionId);
  return locked(runtime, async () => {
    const record = await readTeamConnection(runtime.root, connectionId);
    const intent = await intentFor(runtime, connectionId);
    const managed = intent?.operation === 'create';
    const open = await openConnection(runtime, record, managed);
    return { connection: publicConnection(record, managed, runtime), open };
  });
}
export type ProductTeamRequest = {
  runtime: ProductTeamRuntime;
  method: string;
  pathname: string;
  body?: unknown;
  allowWrites: boolean;
};
export async function handleProductTeamRequest(
  request: ProductTeamRequest,
): Promise<{ status: number; body: unknown } | undefined> {
  const { runtime, method, pathname, body } = request;
  if (!/^\/api\/product\/teams(?:\/|$)/.test(pathname)) return undefined;
  try {
    if (method !== 'GET' && !request.allowWrites)
      fail(403, 'forbidden', 'Team setup is unavailable in this read-only session.');
    if (method === 'GET' && pathname === '/api/product/teams')
      return { status: 200, body: await listProductTeams(runtime, request.allowWrites) };
    if (method === 'POST' && Buffer.byteLength(JSON.stringify(body) ?? '') > 64 * 1024)
      fail(413, 'too_large', 'The team setup request exceeds 64 KiB.');
    if (method === 'POST' && pathname === '/api/product/teams')
      return { status: 201, body: await createProductTeam(runtime, body) };
    if (method === 'POST' && pathname === '/api/product/teams/connections/preview')
      return { status: 200, body: await previewProductTeamConnection(runtime, body) };
    if (method === 'POST' && pathname === '/api/product/teams/connections')
      return { status: 201, body: await saveProductTeamConnection(runtime, body) };
    const credentials = /^\/api\/product\/teams\/([a-f0-9-]{36})\/credentials(\/preview)?$/.exec(
      pathname,
    );
    if (method === 'POST' && credentials?.[1])
      return {
        status: 200,
        body: credentials[2]
          ? await previewProductTeamCredential(runtime, credentials[1], body)
          : await saveProductTeamCredential(runtime, credentials[1], body),
      };
    const cancellation = /^\/api\/product\/teams\/requests\/([a-f0-9-]{36})\/cancel$/.exec(
      pathname,
    );
    if (method === 'POST' && cancellation?.[1])
      return { status: 200, body: await cancelProductTeamRequest(runtime, cancellation[1], body) };
    const receipt = /^\/api\/product\/teams\/requests\/([a-f0-9-]{36})$/.exec(pathname);
    if (method === 'GET' && receipt?.[1])
      return { status: 200, body: await inspectProductTeamRequest(runtime, receipt[1]) };
    const open = /^\/api\/product\/teams\/([a-f0-9-]{36})\/open$/.exec(pathname);
    if (method === 'POST' && open?.[1]) {
      if (
        body !== undefined &&
        (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length)
      )
        fail(400, 'invalid_request', 'Opening a team uses an empty request body.');
      return { status: 200, body: await openProductTeam(runtime, open[1]) };
    }
    return {
      status: 404,
      body: { error: { code: 'not_found', message: 'Unknown team setup endpoint.' } },
    };
  } catch (error) {
    if (error instanceof TeamStoreError)
      return {
        status: error.status,
        body: { error: { code: error.code, message: error.message } },
      };
    return {
      status: 502,
      body: {
        error: {
          code: 'team_setup_unavailable',
          message:
            'The team setup could not be completed. Keep the original request and inspect its saved result before retrying.',
        },
      },
    };
  }
}
