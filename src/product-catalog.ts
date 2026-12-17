import { randomUUID } from 'node:crypto';
import { readGitSkillSource } from './git-skill-source.js';
import { buildProductResourceSkillFiles } from './product-resource-skill.js';
import { lstat, mkdir, open, opendir, realpath, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, withLock, writeNew } from './files.js';
import {
  getTeamIdentity,
  getTeamCatalogIdentity,
  listTeamMembers,
  getTeamRequirement,
  getTeamRequestReceipt,
  TeamStoreError,
} from './team-store.js';
import { openWorkspace } from './workspace.js';
import { readTaskDefinition } from './task.js';
import {
  teamIdSchema,
  productCatalogActorSchema,
  productResourceSchema,
  productResourceFieldsSchema,
  gitSkillImportInputSchema,
  gitSkillImportApplySchema,
  type GitSkillImportInput,
  resourceImprovementApplySchema,
  teamResourceContributionInputSchema,
  teamResourceContributionEnvelopeSchema,
  teamResourceContributionDecisionSchema,
  teamResourceContributionViewSchema,
  type TeamResourceContributionInput,
  productResourceCreateSchema,
  productResourcePatchSchema,
  productResourceQuerySchema,
  productProjectSummaryQuerySchema,
  workspaceDefinitionSchema,
  type ProductResource,
  type ProductResourceQuery,
} from './schema.js';
import {
  LOCAL_CATALOG_DIRECTORY,
  catalogAuthority,
  localCatalogSqlite,
  sqliteCatalogIndex,
  sqliteCatalogRequest,
  commitSqliteCatalog,
  activateSqliteCatalog,
  recoverSqliteCatalog,
} from './product-catalog-storage.js';
import {
  selectedTeamPostgres,
  withTeamPostgres,
  readPostgresTeamRecord,
  createPostgresTeamRecord,
  replacePostgresTeamRecord,
  listPostgresTeamRecords,
} from './team-postgres.js';
import { MAX_FILE_BYTES } from './files.js';
export { productResourceSchema, PRODUCT_RESOURCE_CONTENT_BYTES } from './schema.js';
export type { ProductResource } from './schema.js';
const DIRECTORY = LOCAL_CATALOG_DIRECTORY;

/** Projects and shared resources belong to exactly one owner.
 *
 * Local work and every team used to share a single index, so a project had no
 * owning space and a team could silently read another team's projects. The
 * directory is now derived from the owner: local work keeps its original path,
 * and each team gets its own. */
function catalogDirectory(scope: string | null | undefined): string {
  return scope ? DIRECTORY + '/spaces/' + scope : DIRECTORY;
}
const id = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase(), 'Use a canonical lowercase UUID');
const workId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const safeText = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const label = safeText(256)
  .trim()
  .min(1)
  .refine((value) => !/[\r\n]/.test(value));
const sourceId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const unique = <T extends z.ZodType>(schema: T) =>
  z
    .array(schema)
    .refine((values) => new Set(values).size === values.length, 'Remove duplicate values');
const actorSchema = productCatalogActorSchema;
const repositoryUrl = safeText(4096)
  .trim()
  .min(1)
  .refine((value) => {
    if (/[\s\\?#]/.test(value)) return false;
    if (/^git@(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\]):.+$/.test(value))
      return true;
    try {
      const parsed = new URL(value);
      return (
        /^https?:\/\//i.test(value) &&
        ['http:', 'https:'].includes(parsed.protocol) &&
        Boolean(parsed.hostname) &&
        !parsed.username &&
        !parsed.password &&
        !/^https?:\/\/[^/]*@/i.test(value)
      );
    } catch {
      return false;
    }
  }, 'Use an HTTP(S) or git@host:path repository reference without credentials, query or fragment');
const projectRepositories = z
  .array(
    z.strictObject({
      id,
      name: safeText(160)
        .trim()
        .min(1)
        .refine((value) => !/[\r\n]/.test(value), 'Use a single-line repository name'),
      url: repositoryUrl,
      defaultBranch: safeText(256)
        .trim()
        .refine((value) => !/[\r\n]/.test(value), 'Use a single-line default branch')
        .default(''),
      description: safeText(4096).default(''),
    }),
  )
  .max(16)
  .refine(
    (repositories) =>
      new Set(repositories.map((repository) => repository.id)).size === repositories.length,
    'Repository identities must be unique',
  );
const projectAcceptance = unique(safeText(1024).trim().min(1)).max(32);
const projectFields = z.strictObject({
  name: label,
  description: safeText(8192).default(''),
  owner: safeText(256).default(''),
  sourceIds: unique(sourceId).default([]),
  workIds: unique(workId).default([]),
});
const projectDetailFields = {
  ownerMemberId: teamIdSchema.nullable(),
  repositories: projectRepositories,
  workingAgreement: safeText(16384),
  acceptanceCriteria: projectAcceptance,
};
const metadata = {
  id,
  status: z.enum(['active', 'archived']),
  revision: z.number().int().positive().safe(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  updatedBy: actorSchema,
};
export const productProjectSchema = projectFields.extend({
  ...metadata,
  ownerMemberId: projectDetailFields.ownerMemberId.default(null),
  repositories: projectDetailFields.repositories.default([]),
  workingAgreement: projectDetailFields.workingAgreement.default(''),
  acceptanceCriteria: projectDetailFields.acceptanceCriteria.default([]),
});
export type ProductProject = z.infer<typeof productProjectSchema>;
/** `space` is the owning team identity. Every project and shared resource belongs
 * to exactly one space, so one team can never read another team's catalog. */
export type ProductCatalogAccess =
  { mode: 'local' } | { mode: 'team'; credential: string; space: string };
export type ProductCatalogActor = z.infer<typeof actorSchema>;
const localAccess: ProductCatalogAccess = { mode: 'local' };

const projectCreateSchema = z.strictObject({
  requestId: id,
  // New fields are optional in request identities. Adding record defaults here
  // would change old create input digests and reject their exact saved retries.
  project: projectFields.extend({
    ownerMemberId: projectDetailFields.ownerMemberId.optional(),
    repositories: projectDetailFields.repositories.optional(),
    workingAgreement: projectDetailFields.workingAgreement.optional(),
    acceptanceCriteria: projectDetailFields.acceptanceCriteria.optional(),
  }),
});
const projectPatchSchema = z.strictObject({
  requestId: id,
  expectedRevision: z.number().int().positive().safe(),
  changes: z
    .strictObject({
      name: label.optional(),
      description: safeText(8192).optional(),
      owner: safeText(256).optional(),
      ownerMemberId: projectDetailFields.ownerMemberId.optional(),
      repositories: projectDetailFields.repositories.optional(),
      workingAgreement: projectDetailFields.workingAgreement.optional(),
      acceptanceCriteria: projectDetailFields.acceptanceCriteria.optional(),
      sourceIds: unique(sourceId).optional(),
      workIds: unique(workId).optional(),
      status: z.enum(['active', 'archived']).optional(),
    })
    .refine((value) => Object.keys(value).length > 0, 'Specify at least one change'),
});
const resourceCreateSchema = productResourceCreateSchema;
const resourcePatchSchema = productResourcePatchSchema;
const assignmentSchema = z
  .strictObject({
    requestId: id,
    projectId: id,
    workId,
    expectedRevision: z.number().int().positive().safe(),
    previousProjectId: id.optional(),
    expectedPreviousRevision: z.number().int().positive().safe().optional(),
  })
  .refine(
    (value) => Boolean(value.previousProjectId) === Boolean(value.expectedPreviousRevision),
    'Moving work requires the previous project and its revision',
  );
const initialAssignmentSchema = z.strictObject({
  requestId: id,
  projectId: id,
  workId,
  creationRequestId: id,
});
const headSchema = z.strictObject({
  id,
  requestId: id,
  revision: z.number().int().positive().safe(),
});
type Head = z.infer<typeof headSchema>;
const indexSchema = z.strictObject({
  format: z.literal(1),
  revision: z.number().int().nonnegative().safe(),
  projects: z.array(headSchema),
  resources: z.array(headSchema),
});
type Index = z.infer<typeof indexSchema>;
const changeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('project'),
    id,
    previous: headSchema.nullable(),
    record: productProjectSchema,
  }),
  z.strictObject({
    kind: z.literal('resource'),
    id,
    previous: headSchema.nullable(),
    record: productResourceSchema,
  }),
]);
type Change = z.infer<typeof changeSchema>;
const transactionSchema = z.strictObject({
  format: z.literal(1),
  requestId: id,
  inputDigest: z.string().regex(/^[a-f0-9]{64}$/),
  actor: actorSchema,
  primaryId: id,
  previousProjectId: id.optional(),
  changes: z.array(changeSchema).min(1).max(2),
});
type Transaction = z.infer<typeof transactionSchema>;
const emptyIndex = (): Index => ({ format: 1, revision: 0, projects: [], resources: [] });

function fail(status: number, code: string, message: string): never {
  throw new TeamStoreError(status, code, message);
}
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success)
    fail(
      400,
      'invalid_request',
      result.error.issues
        .map((item) => item.message)
        .slice(0, 3)
        .join('; '),
    );
  return JSON.parse(JSON.stringify(result.data)) as T;
}
function stored<T>(schema: z.ZodType<T>, bytes: Buffer): T {
  try {
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('encoding');
    const result = schema.safeParse(JSON.parse(text));
    if (result.success) return result.data;
  } catch {
    /* Report no file contents or local paths. */
  }
  return fail(500, 'invalid_store', 'The product catalog needs local inspection before use.');
}
function absent(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}
async function identity(
  root: string,
  access: ProductCatalogAccess,
  write = false,
): Promise<ProductCatalogActor> {
  if (access.mode === 'local') {
    if (await selectedTeamPostgres(root))
      fail(403, 'forbidden', 'A PostgreSQL team binding is not a local catalog workspace.');
    return { id: 'local', name: 'Local owner', role: 'maintainer' };
  }
  const actual = await getTeamCatalogIdentity(root, access.credential);
  if (actual.catalogSpace !== access.space)
    fail(403, 'forbidden', 'The selected team catalog identity changed.');
  const { member } = actual.identity;
  if (write && member.role !== 'maintainer')
    fail(403, 'forbidden', 'Only a team maintainer can change projects and shared resources.');
  return { id: member.id, name: member.name, role: member.role };
}
async function readPrivate(root: string, relative: string): Promise<Buffer> {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return readPostgresTeamRecord(root, postgres, relative, MAX_FILE_BYTES);
  const path = await boundedPath(root, relative);
  const info = await lstat(path);
  const uid = process.getuid?.();
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.mode & 0o077 ||
    (uid !== undefined && info.uid !== uid)
  )
    fail(500, 'invalid_store', 'Product catalog records must be private regular files.');
  return readBounded(path);
}
async function catalogLock<T>(root: string, action: () => Promise<T>) {
  const postgres = await selectedTeamPostgres(root);
  return postgres ? withTeamPostgres(root, postgres, action) : withLock(root, action);
}
async function createCatalogRecord(root: string, relative: string, bytes: Buffer | string) {
  const postgres = await selectedTeamPostgres(root);
  if (postgres) return createPostgresTeamRecord(postgres, relative, bytes);
  await writeNew(await boundedPath(root, relative, true), bytes);
}
async function syncCatalogDirectory(root: string, relative: string) {
  if (await selectedTeamPostgres(root)) return;
  await syncDirectory(await boundedPath(root, relative));
}
function parseIndex(bytes: Buffer) {
  const index = stored(indexSchema, bytes);
  for (const heads of [index.projects, index.resources]) {
    if (new Set(heads.map((item) => item.id)).size !== heads.length)
      fail(500, 'invalid_store', 'Product catalog identities are inconsistent.');
  }
  return index;
}
async function loadIndex(
  root: string,
  directory: string,
): Promise<{ index: Index; bytes: Buffer | null }> {
  const sqlite = await localCatalogSqlite(root, directory);
  if (sqlite) {
    const bytes = await sqliteCatalogIndex(sqlite);
    return { index: parseIndex(bytes), bytes };
  }
  let bytes: Buffer;
  try {
    bytes = await readPrivate(root, directory + '/index.json');
  } catch (error) {
    if (absent(error)) return { index: emptyIndex(), bytes: null };
    throw error;
  }
  return { index: parseIndex(bytes), bytes };
}
function parseTransaction(requestId: string, bytes: Buffer): Transaction {
  const value = stored(transactionSchema, bytes);
  if (
    !value.changes.some((change) => change.id === value.primaryId) ||
    value.requestId !== requestId ||
    new Set(value.changes.map((change) => change.kind + ':' + change.id)).size !==
      value.changes.length
  )
    fail(500, 'invalid_store', 'A product catalog revision is inconsistent.');
  for (const change of value.changes) {
    if (
      change.record.id !== change.id ||
      change.record.revision !== (change.previous?.revision ?? 0) + 1 ||
      (change.previous && change.previous.id !== change.id)
    )
      fail(500, 'invalid_store', 'A product catalog revision is inconsistent.');
  }
  return value;
}
async function transactionBytes(
  root: string,
  directory: string,
  requestId: string,
): Promise<Buffer | null> {
  const sqlite = await localCatalogSqlite(root, directory);
  if (sqlite) return sqliteCatalogRequest(sqlite, requestId);
  try {
    return await readPrivate(root, directory + '/transactions/' + requestId + '.json');
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
async function transaction(
  root: string,
  directory: string,
  requestId: string,
): Promise<Transaction | null> {
  const bytes = await transactionBytes(root, directory, requestId);
  return bytes ? parseTransaction(requestId, bytes) : null;
}
async function atHead(
  root: string,
  directory: string,
  kind: 'project' | 'resource',
  head: Head,
): Promise<Change> {
  const saved = await transaction(root, directory, head.requestId);
  const change = saved?.changes.find((item) => item.kind === kind && item.id === head.id);
  if (!change || change.record.revision !== head.revision)
    fail(500, 'invalid_store', 'A catalog revision is missing or inconsistent.');
  return change;
}
function findHead(index: Index, kind: 'project' | 'resource', entityId: string): Head {
  const result = (kind === 'project' ? index.projects : index.resources).find(
    (item) => item.id === entityId,
  );
  if (!result)
    fail(404, 'not_found', kind === 'project' ? 'Project not found.' : 'Resource not found.');
  return result;
}
async function projectsFrom(
  root: string,
  directory: string,
  index: Index,
): Promise<ProductProject[]> {
  const items: ProductProject[] = [];
  for (const head of index.projects) {
    const change = await atHead(root, directory, 'project', head);
    if (change.kind === 'project') items.push(change.record);
  }
  return items;
}
export function canEditProductResource(actor: ProductCatalogActor, resource: ProductResource) {
  if (actor.role === 'viewer') return false;
  return (
    actor.role === 'maintainer' ||
    actor.id === resource.createdBy.id ||
    actor.id === resource.ownerMemberId
  );
}
export function productResourceDigest(resource: ProductResource) {
  return sha256(canonical(resource));
}
function resourceSummary(resource: ProductResource, actor: ProductCatalogActor) {
  const {
    content,
    skillFiles: _skillFiles,
    gitSkillSource: _gitSkillSource,
    ...metadata
  } = resource;
  return {
    ...metadata,
    digest: productResourceDigest(resource),
    contentBytes: Buffer.byteLength(content, 'utf8'),
    hasContent: Boolean(content.trim()),
    canEdit: canEditProductResource(actor, resource),
  };
}
const resourceCursor = z.strictObject({
  revision: z.number().int().nonnegative().safe(),
  after: id,
  queryDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
async function resourcePage(
  root: string,
  directory: string,
  index: Index,
  actor: ProductCatalogActor,
  value: ProductResourceQuery,
) {
  const query = parse(productResourceQuerySchema, value);
  const { after, ...filters } = query;
  const queryDigest = sha256(canonical(filters));
  let afterId = '';
  if (after) {
    let cursor: z.infer<typeof resourceCursor>;
    try {
      cursor = resourceCursor.parse(JSON.parse(Buffer.from(after, 'base64url').toString('utf8')));
    } catch {
      return fail(400, 'invalid_request', 'Use the resource continuation returned by this query.');
    }
    if (cursor.revision !== index.revision || cursor.queryDigest !== queryDigest)
      return fail(
        409,
        'resource_query_changed',
        'The resource directory or query changed. Read its first page again.',
      );
    afterId = cursor.after;
  }
  if (
    query.project &&
    query.project !== 'common' &&
    !index.projects.some((project) => project.id === query.project)
  )
    return fail(404, 'not_found', 'The selected project is not in this resource directory.');
  const heads = [...index.resources].sort((a, b) => a.id.localeCompare(b.id));
  if (afterId && !heads.some((head) => head.id === afterId))
    return fail(409, 'resource_query_changed', 'The resource continuation is no longer present.');
  const items = [];
  let scanned = 0;
  let last = afterId;
  const start = afterId ? heads.findIndex((head) => head.id === afterId) + 1 : 0;
  let position = start;
  const needle = query.q.toLocaleLowerCase();
  for (; position < heads.length && items.length < query.limit && scanned < 200; position++) {
    const head = heads[position]!;
    last = head.id;
    scanned++;
    const change = await atHead(root, directory, 'resource', head);
    if (change.kind !== 'resource')
      return fail(500, 'invalid_store', 'Resource revision is inconsistent.');
    const resource = change.record;
    if (query.status !== 'all' && resource.status !== query.status) continue;
    if (query.type && resource.type !== query.type) continue;
    if (query.use && resource.defaultUse !== query.use) continue;
    if (
      query.tag &&
      !resource.tags.some((tag) => tag.toLocaleLowerCase() === query.tag!.toLocaleLowerCase())
    )
      continue;
    if (query.project === 'common' && resource.projectIds.length) continue;
    if (
      query.project &&
      query.project !== 'common' &&
      resource.projectIds.length &&
      !resource.projectIds.includes(query.project)
    )
      continue;
    if (
      needle &&
      ![
        resource.name,
        resource.description,
        resource.owner,
        resource.tags.join(' '),
        resource.content,
      ].some((text) => text.toLocaleLowerCase().includes(needle))
    )
      continue;
    items.push(resourceSummary(resource, actor));
  }
  return {
    revision: index.revision,
    items,
    resourceCount: heads.length,
    next:
      position < heads.length && last
        ? Buffer.from(
            JSON.stringify({
              revision: index.revision,
              after: last,
              queryDigest,
            }),
          ).toString('base64url')
        : null,
    scanned,
  };
}
export async function listProductResources(
  root: string,
  query: ProductResourceQuery = {},
  access: ProductCatalogAccess = localAccess,
) {
  const actor = await identity(root, access);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const { index } = await loadIndex(root, directory);
  return resourcePage(root, directory, index, actor, query);
}
export async function listProductProjectSummaries(
  root: string,
  value: z.input<typeof productProjectSummaryQuerySchema> = {},
  access: ProductCatalogAccess = localAccess,
) {
  await identity(root, access);
  const query = parse(productProjectSummaryQuerySchema, value);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const { index } = await loadIndex(root, directory);
  const queryDigest = sha256(canonical({ kind: 'project-summary', limit: query.limit }));
  let afterId = '';
  if (query.after) {
    let cursor: z.infer<typeof resourceCursor>;
    try {
      cursor = resourceCursor.parse(
        JSON.parse(Buffer.from(query.after, 'base64url').toString('utf8')),
      );
    } catch {
      return fail(400, 'invalid_request', 'Use the returned project continuation.');
    }
    if (cursor.revision !== index.revision || cursor.queryDigest !== queryDigest)
      return fail(
        409,
        'resource_query_changed',
        'The project directory changed. Read its first page again.',
      );
    afterId = cursor.after;
  }
  const heads = [...index.projects].sort((a, b) => a.id.localeCompare(b.id));
  if (afterId && !heads.some((head) => head.id === afterId))
    return fail(409, 'resource_query_changed', 'The project continuation is no longer present.');
  const start = afterId ? heads.findIndex((head) => head.id === afterId) + 1 : 0;
  const selected = heads.slice(start, start + query.limit);
  const items = [];
  for (const head of selected) {
    const change = await atHead(root, directory, 'project', head);
    if (change.kind !== 'project')
      return fail(500, 'invalid_store', 'Project revision is inconsistent.');
    items.push({ id: change.record.id, name: change.record.name, status: change.record.status });
  }
  return {
    revision: index.revision,
    items,
    projectCount: heads.length,
    next:
      start + selected.length < heads.length && selected.length
        ? Buffer.from(
            JSON.stringify({ revision: index.revision, after: selected.at(-1)!.id, queryDigest }),
          ).toString('base64url')
        : null,
  };
}
export async function readProductCatalog(root: string, access: ProductCatalogAccess = localAccess) {
  const actor = await identity(root, access);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const { index } = await loadIndex(root, directory);
  const resources = await resourcePage(root, directory, index, actor, { limit: 50 });
  return {
    revision: index.revision,
    projects: await projectsFrom(root, directory, index),
    resources: resources.items,
    resourceCount: resources.resourceCount,
    resourcesNext: resources.next,
    actor,
    scope:
      access.mode === 'team'
        ? {
            mode: 'team' as const,
            name: (await getTeamIdentity(root, access.credential)).workspace.name,
          }
        : { mode: 'local' as const, name: '本机空间' },
    capabilities: {
      canManage: actor.role === 'maintainer',
      canCreateResources: actor.role !== 'viewer',
      canAddCreatedWork:
        access.mode === 'team' && (actor.role === 'maintainer' || actor.role === 'contributor'),
    },
  };
}
export async function readProductProject(
  root: string,
  projectId: string,
  access: ProductCatalogAccess = localAccess,
) {
  parse(id, projectId);
  await identity(root, access);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const { index } = await loadIndex(root, directory);
  const change = await atHead(root, directory, 'project', findHead(index, 'project', projectId));
  if (change.kind !== 'project')
    return fail(500, 'invalid_store', 'Project revision is inconsistent.');
  return change.record;
}
export async function readProductResource(
  root: string,
  resourceId: string,
  access: ProductCatalogAccess = localAccess,
) {
  parse(id, resourceId);
  await identity(root, access);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const { index } = await loadIndex(root, directory);
  const change = await atHead(root, directory, 'resource', findHead(index, 'resource', resourceId));
  if (change.kind !== 'resource')
    return fail(500, 'invalid_store', 'Resource revision is inconsistent.');
  return change.record;
}
export async function readProductResourceDetail(
  root: string,
  resourceId: string,
  access: ProductCatalogAccess = localAccess,
) {
  const actor = await identity(root, access);
  const resource = await readProductResource(root, resourceId, access);
  return {
    resource,
    digest: productResourceDigest(resource),
    capabilities: {
      canEdit: canEditProductResource(actor, resource),
      canExportSkill: resource.type === 'skill' && resource.status === 'active',
    },
  };
}
export type ProductHistoryOptions = { limit?: number; beforeRevision?: number };
const historyOptionsSchema = z.strictObject({
  limit: z.number().int().min(1).max(50).default(20),
  beforeRevision: z.number().int().positive().safe().optional(),
});
async function history(
  root: string,
  kind: 'project' | 'resource',
  entityId: string,
  access: ProductCatalogAccess,
  options: ProductHistoryOptions,
) {
  parse(id, entityId);
  const page = parse(historyOptionsSchema, options);
  await identity(root, access);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const { index } = await loadIndex(root, directory);
  let head: Head | null = findHead(index, kind, entityId);
  const items: (ProductProject | ProductResource)[] = [];
  // Keep historical full versions, including Skill bytes, below the team client's
  // bounded response size. The cursor stays on the last returned revision.
  let remaining = 1024 * 1024;
  while (head && items.length < page.limit) {
    const change = await atHead(root, directory, kind, head);
    if (page.beforeRevision === undefined || head.revision < page.beforeRevision) {
      const bytes = Buffer.byteLength(JSON.stringify(change.record), 'utf8');
      if (items.length && bytes + 1 > remaining) break;
      remaining -= bytes + 1;
      items.push(change.record);
    }
    head = change.previous;
  }
  return {
    items,
    nextBeforeRevision: head && items.length ? items[items.length - 1]!.revision : null,
  };
}
export async function readProductProjectHistory(
  root: string,
  projectId: string,
  access: ProductCatalogAccess = localAccess,
  options: ProductHistoryOptions = {},
) {
  const page = await history(root, 'project', projectId, access, options);
  return { projectId, ...page, items: page.items as ProductProject[] };
}
export async function readProductResourceHistory(
  root: string,
  resourceId: string,
  access: ProductCatalogAccess = localAccess,
  options: ProductHistoryOptions = {},
) {
  const page = await history(root, 'resource', resourceId, access, options);
  return { resourceId, ...page, items: page.items as ProductResource[] };
}
async function validateWork(
  root: string,
  taskId: string,
  access: ProductCatalogAccess,
): Promise<void> {
  if (access.mode === 'team') {
    await getTeamRequirement(root, access.credential, taskId);
    return;
  }
  try {
    await readTaskDefinition(await openWorkspace(root), taskId);
  } catch {
    fail(409, 'invalid_binding', 'The selected work is not available in this workspace.');
  }
}
async function projectOwnerName(root: string, ownerMemberId: string): Promise<string> {
  const member = (await listTeamMembers(root)).find(
    (candidate) => candidate.id === ownerMemberId && candidate.status === 'active',
  );
  if (!member)
    fail(409, 'invalid_binding', 'Choose an active member of this team as the project owner.');
  return member.name;
}
async function resolveProjectOwner(
  root: string,
  project: ProductProject,
  access: ProductCatalogAccess,
  options: { previous?: ProductProject; clear?: boolean } = {},
): Promise<ProductProject> {
  if (access.mode === 'local') return project;
  if (project.ownerMemberId) {
    if (project.ownerMemberId === options.previous?.ownerMemberId)
      return { ...project, owner: options.previous.owner };
    return { ...project, owner: await projectOwnerName(root, project.ownerMemberId) };
  }
  if (options.clear) return { ...project, owner: '' };
  if (project.owner.trim())
    fail(409, 'invalid_binding', 'Choose a team member instead of entering an owner display name.');
  return { ...project, owner: '' };
}
async function validateProject(
  root: string,
  value: ProductProject,
  all: ProductProject[],
  access: ProductCatalogAccess,
  previous?: ProductProject,
) {
  // Team membership writers use the same root .clinx/write.lock held by mutate.
  // This read adds no nested lock and never grants the selected owner permissions.
  if (value.ownerMemberId) {
    if (access.mode !== 'team')
      fail(409, 'invalid_binding', 'A team member owner can only be selected for a team project.');
    if (value.ownerMemberId === previous?.ownerMemberId) {
      if (value.owner !== previous.owner)
        fail(409, 'conflict', 'An unchanged owner binding must retain its recorded member name.');
    } else if ((await projectOwnerName(root, value.ownerMemberId)) !== value.owner)
      fail(409, 'conflict', 'The selected member changed. Review the project owner before saving.');
  } else if (access.mode === 'team' && value.owner)
    fail(409, 'invalid_binding', 'A team project owner requires a member binding.');
  const addedSources = value.sourceIds.filter((source) => !previous?.sourceIds.includes(source));
  if (access.mode === 'local' && addedSources.length) {
    let available: Set<string>;
    try {
      available = new Set((await openWorkspace(root)).config.sources.map((source) => source.id));
    } catch {
      return fail(
        409,
        'invalid_binding',
        'Configure this workspace before assigning source identities.',
      );
    }
    if (addedSources.some((source) => !available.has(source)))
      fail(409, 'invalid_binding', 'A selected source does not belong to this workspace.');
  }
  for (const taskId of value.workIds) {
    if (!previous?.workIds.includes(taskId)) await validateWork(root, taskId, access);
    if (all.some((project) => project.id !== value.id && project.workIds.includes(taskId)))
      fail(
        409,
        'assignment_conflict',
        'This work already belongs to another project. Move it using both current project revisions.',
      );
  }
}
async function resolveResourceOwner(
  root: string,
  resource: ProductResource,
  access: ProductCatalogAccess,
  previous?: ProductResource,
): Promise<ProductResource> {
  if (access.mode === 'local') {
    if (resource.ownerMemberId)
      fail(409, 'invalid_binding', 'A team member can only maintain a resource in that team.');
    return resource;
  }
  if (resource.ownerMemberId) {
    if (resource.ownerMemberId === previous?.ownerMemberId)
      return { ...resource, owner: previous.owner };
    const member = (await listTeamMembers(root)).find(
      (item) =>
        item.id === resource.ownerMemberId && item.status === 'active' && item.role !== 'viewer',
    );
    if (!member)
      fail(
        409,
        'invalid_binding',
        'Choose an active team member with editing rights as the resource maintainer.',
      );
    return { ...resource, owner: member.name };
  }
  return { ...resource, owner: '' };
}
async function validateResource(
  root: string,
  value: ProductResource,
  projects: ProductProject[],
  access: ProductCatalogAccess,
  previous?: ProductResource,
) {
  if (value.type === 'collection') {
    if (
      !value.collectionMembers?.length ||
      value.defaultUse !== 'reference' ||
      value.gitSkillSource ||
      value.skillName !== null ||
      value.skillFiles?.length
    )
      fail(
        400,
        'invalid_request',
        'A collection references other resources; it is not a package, method or executable asset.',
      );
    if (
      !previous ||
      previous.type !== 'collection' ||
      canonical(previous.collectionMembers) !== canonical(value.collectionMembers) ||
      (previous.status !== 'active' && value.status === 'active')
    ) {
      for (const member of value.collectionMembers) {
        if (member.resourceId === value.id)
          fail(400, 'invalid_request', 'A collection cannot contain itself.');
        const selected = await readProductResource(root, member.resourceId, access);
        if (
          selected.status !== 'active' ||
          selected.type === 'collection' ||
          selected.type === 'workspace-definition'
        )
          fail(
            409,
            'invalid_binding',
            'A collection member must be an active knowledge, Skill or service in the same catalog.',
          );
        if (
          (member.useAs !== 'reference' && !selected.content.trim()) ||
          (selected.type === 'service' && member.useAs !== 'reference')
        )
          fail(
            400,
            'invalid_request',
            'The selected collection member does not support the intended use.',
          );
      }
    }
  } else if (value.collectionMembers !== undefined)
    fail(400, 'invalid_request', 'Only a collection may contain member references.');
  if (previous && (previous.type === 'collection') !== (value.type === 'collection'))
    fail(
      409,
      'conflict',
      'A collection and a leaf resource have distinct identities; create a separate resource.',
    );
  if (value.type !== 'collection' && !value.content.trim() && !value.url)
    fail(400, 'invalid_request', 'Provide resource content or an authoritative URL.');
  if (value.type === 'service' && !value.url)
    fail(400, 'invalid_request', 'A service resource needs its HTTP(S) entry URL.');
  if (value.type === 'skill') {
    if (
      !value.skillName ||
      !value.description.trim() ||
      value.description.length > 1024 ||
      !value.content.trim()
    )
      fail(
        400,
        'invalid_request',
        'A Skill needs its standard name, a description within 1024 characters, and Markdown instructions.',
      );
  } else if (value.skillName !== null || value.skillFiles?.length)
    fail(400, 'invalid_request', 'Only a Skill has a Skill package name or attachments.');
  if (value.gitSkillSource) {
    if (value.type !== 'skill')
      fail(400, 'invalid_request', 'Only a Skill can have a Git package source.');
    try {
      buildProductResourceSkillFiles(value, productResourceDigest(value));
    } catch (error) {
      fail(
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'Invalid Git Skill package.',
      );
    }
  }
  if (value.defaultUse !== 'reference' && !value.content.trim())
    fail(
      400,
      'invalid_request',
      'Requirement or method material needs readable content; a URL alone is a reference.',
    );
  if (value.type === 'workspace-definition') {
    let definition: unknown;
    try {
      definition = JSON.parse(value.content);
    } catch {
      fail(400, 'invalid_request', 'An explicit workspace definition must contain valid JSON.');
    }
    if (definition && typeof definition === 'object' && 'definition' in definition)
      definition = definition.definition;
    if (!workspaceDefinitionSchema.safeParse(definition).success)
      fail(
        400,
        'invalid_request',
        'The workspace definition must satisfy the portable definition schema.',
      );
  }
  if (value.projectIds.some((projectId) => !projects.some((project) => project.id === projectId)))
    fail(409, 'invalid_binding', 'A selected project does not exist in this catalog.');
  const resolved = await resolveResourceOwner(root, value, access, previous);
  if (resolved.owner !== value.owner)
    fail(
      409,
      'conflict',
      'The resource maintainer changed. Review the current member before saving.',
    );
}
async function syncDirectory(path: string) {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
async function ensureDirectories(root: string, directory: string) {
  if (await selectedTeamPostgres(root)) return;
  for (const relative of [directory, directory + '/transactions']) {
    const path = await boundedPath(root, relative, true);
    await mkdir(path, { recursive: true, mode: 0o700 });
    const info = await lstat(await boundedPath(root, relative));
    const uid = process.getuid?.();
    if (!info.isDirectory() || info.mode & 0o077 || (uid !== undefined && info.uid !== uid))
      fail(500, 'invalid_store', 'Use private directories for product catalog records.');
  }
}
async function publishIndex(
  root: string,
  directory: string,
  previous: Buffer | null,
  index: Index,
) {
  const indexPath = directory + '/index.json';
  const bytes = Buffer.from(JSON.stringify(index) + '\n');
  const postgres = await selectedTeamPostgres(root);
  if (postgres) {
    if (previous === null) return createPostgresTeamRecord(postgres, indexPath, bytes);
    return replacePostgresTeamRecord(postgres, indexPath, previous, bytes);
  }
  const path = await boundedPath(root, indexPath, true);
  if (previous === null) {
    await writeNew(path, bytes);
    await syncDirectory(await boundedPath(root, directory));
    return;
  }
  if (!(await readPrivate(root, indexPath)).equals(previous))
    fail(409, 'conflict', 'The product catalog changed. Reload before saving.');
  const temporary = join(await boundedPath(root, directory), '.catalog-' + randomUUID() + '.tmp');
  await writeNew(temporary, bytes);
  try {
    await rename(temporary, path);
    await syncDirectory(await boundedPath(root, directory));
  } finally {
    await unlink(temporary).catch((error: unknown) => {
      if (!absent(error)) throw error;
    });
  }
}
function resultOf(value: Transaction, replayed: boolean) {
  const primary = value.changes.find((change) => change.id === value.primaryId)!;
  if (primary.kind === 'resource') return { resource: primary.record, replayed };
  const previous = value.changes.find((change) => change.id === value.previousProjectId);
  return {
    project: primary.record,
    ...(previous?.kind === 'project' ? { previousProject: previous.record } : {}),
    replayed,
  };
}
async function committed(
  root: string,
  directory: string,
  index: Index,
  saved: Transaction,
): Promise<boolean> {
  const states: boolean[] = [];
  for (const change of saved.changes) {
    let head: Head | null =
      (change.kind === 'project' ? index.projects : index.resources).find(
        (item) => item.id === change.id,
      ) ?? null;
    while (head && head.revision > change.record.revision)
      head = (await atHead(root, directory, change.kind, head)).previous;
    states.push(head?.revision === change.record.revision && head.requestId === saved.requestId);
  }
  if (states.some(Boolean) && !states.every(Boolean))
    fail(500, 'invalid_store', 'An atomic product catalog change is incomplete.');
  return states.every(Boolean);
}
function canPublish(index: Index, saved: Transaction) {
  for (const change of saved.changes) {
    const current = (change.kind === 'project' ? index.projects : index.resources).find(
      (item) => item.id === change.id,
    );
    if (canonical(current ?? null) !== canonical(change.previous))
      fail(
        409,
        'conflict',
        'The product catalog changed after this request. Reload before creating a new request.',
      );
  }
}
async function mutate(
  root: string,
  requestId: string,
  operation: string,
  input: unknown,
  access: ProductCatalogAccess,
  make: (
    index: Index,
    actor: ProductCatalogActor,
    directory: string,
  ) => Promise<Omit<Transaction, 'format' | 'requestId' | 'inputDigest' | 'actor'>>,
  authorizeWrite?: (actor: ProductCatalogActor) => Promise<void>,
  beforePublish?: () => Promise<void>,
) {
  // Legacy team catalogs derive their namespace from the exact input path.
  // Canonicalize the lock/storage root, but preserve that routing identity.
  const namespaceRoot = root;
  root = await realpath(root);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  try {
    return await catalogLock(root, async () => {
      if ((await realpath(namespaceRoot)) !== root)
        fail(409, 'conflict', 'The catalog directory changed before publication.');
      const actor = await identity(namespaceRoot, access, !authorizeWrite);
      if (authorizeWrite) await authorizeWrite(actor);
      const sqlite = await localCatalogSqlite(root, directory);
      const { index, bytes } = await loadIndex(root, directory);
      const inputDigest = sha256(canonical({ operation, input }));
      const priorRequest = await transactionBytes(root, directory, requestId);
      let saved = priorRequest ? parseTransaction(requestId, priorRequest) : null;
      if (saved) {
        if (saved.actor.id !== actor.id || saved.inputDigest !== inputDigest)
          fail(
            409,
            'request_conflict',
            'This request ID was used for different content or by another member.',
          );
        if (await committed(root, directory, index, saved)) return resultOf(saved, true);
        canPublish(index, saved);
        // Recheck existence and ownership before publishing an interrupted save.
        const projects = await projectsFrom(root, directory, index);
        for (const change of saved.changes) {
          if (change.kind === 'project') {
            const others = projects.filter(
              (project) =>
                !saved!.changes.some((item) => item.kind === 'project' && item.id === project.id),
            );
            const previous = change.previous
              ? await atHead(root, directory, 'project', change.previous)
              : undefined;
            await validateProject(
              root,
              change.record,
              others,
              access,
              previous?.kind === 'project' ? previous.record : undefined,
            );
          } else {
            const previous = change.previous
              ? await atHead(root, directory, 'resource', change.previous)
              : undefined;
            await validateResource(
              root,
              change.record,
              projects,
              access,
              previous?.kind === 'resource' ? previous.record : undefined,
            );
          }
        }
      } else {
        saved = transactionSchema.parse({
          format: 1,
          requestId,
          inputDigest,
          actor,
          ...(await make(index, actor, directory)),
        });
        if (!sqlite) {
          await ensureDirectories(root, directory);
          await createCatalogRecord(
            root,
            directory + '/transactions/' + requestId + '.json',
            JSON.stringify(saved) + '\n',
          );
        }
      }
      if (!sqlite) {
        await syncCatalogDirectory(root, directory + '/transactions');
        await syncCatalogDirectory(root, directory);
        await syncCatalogDirectory(root, '.clinx');
      }
      canPublish(index, saved);
      await beforePublish?.();
      for (const change of saved.changes) {
        const heads = change.kind === 'project' ? index.projects : index.resources;
        const head = { id: change.id, requestId, revision: change.record.revision };
        const position = heads.findIndex((item) => item.id === change.id);
        if (position < 0) heads.push(head);
        else heads[position] = head;
      }
      index.revision++;
      if (sqlite) {
        await commitSqliteCatalog(
          sqlite,
          bytes,
          Buffer.from(JSON.stringify(index) + '\n'),
          requestId,
          priorRequest,
          Buffer.from(JSON.stringify(saved) + '\n'),
        );
      } else {
        await publishIndex(root, directory, bytes, index);
      }
      return resultOf(saved, false);
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Another clinx writer holds'))
      fail(
        423,
        'busy',
        'Another save is in progress. Keep this request and inspect its result before retrying.',
      );
    throw error;
  }
}
function checkRevision(actual: number, expected: number) {
  if (actual !== expected)
    fail(
      409,
      'conflict',
      'This item was changed by someone else. Reload and compare your draft before saving.',
    );
}
export async function createProductProject(
  root: string,
  value: unknown,
  access: ProductCatalogAccess = localAccess,
) {
  const given = parse(projectCreateSchema, value);
  return mutate(
    root,
    given.requestId,
    'project.create',
    given,
    access,
    async (index, actor, directory) => {
      const now = new Date().toISOString();
      const project = await resolveProjectOwner(
        root,
        productProjectSchema.parse({
          ...given.project,
          id: randomUUID(),
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
        }),
        access,
      );
      await validateProject(root, project, await projectsFrom(root, directory, index), access);
      return {
        primaryId: project.id,
        changes: [{ kind: 'project', id: project.id, previous: null, record: project }],
      };
    },
  );
}
export async function updateProductProject(
  root: string,
  projectId: string,
  value: unknown,
  access: ProductCatalogAccess = localAccess,
) {
  parse(id, projectId);
  const given = parse(projectPatchSchema, value);
  return mutate(
    root,
    given.requestId,
    'project.update:' + projectId,
    given,
    access,
    async (index, actor, directory) => {
      const head = findHead(index, 'project', projectId);
      const current = await atHead(root, directory, 'project', head);
      if (current.kind !== 'project')
        return fail(500, 'invalid_store', 'Project revision is inconsistent.');
      checkRevision(current.record.revision, given.expectedRevision);
      const project = await resolveProjectOwner(
        root,
        productProjectSchema.parse({
          ...current.record,
          ...given.changes,
          revision: current.record.revision + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: actor,
        }),
        access,
        {
          previous: current.record,
          clear: given.changes.ownerMemberId === null,
        },
      );
      await validateProject(
        root,
        project,
        await projectsFrom(root, directory, index),
        access,
        current.record,
      );
      return {
        primaryId: project.id,
        changes: [{ kind: 'project', id: project.id, previous: head, record: project }],
      };
    },
  );
}
export async function createProductResource(
  root: string,
  value: unknown,
  access: ProductCatalogAccess = localAccess,
) {
  const given = parse(resourceCreateSchema, value);
  return mutate(
    root,
    given.requestId,
    'resource.create',
    given,
    access,
    async (index, actor, directory) => {
      const now = new Date().toISOString();
      const resource = await resolveResourceOwner(
        root,
        productResourceSchema.parse({
          ...given.resource,
          id: randomUUID(),
          status: 'active',
          revision: 1,
          createdAt: now,
          updatedAt: now,
          createdBy: actor,
          updatedBy: actor,
        }),
        access,
      );
      await validateResource(root, resource, await projectsFrom(root, directory, index), access);
      return {
        primaryId: resource.id,
        changes: [{ kind: 'resource', id: resource.id, previous: null, record: resource }],
      };
    },
    async (actor) => {
      if (actor.role === 'viewer')
        fail(403, 'forbidden', 'Read-only members cannot create shared resources.');
    },
  );
}
export async function updateProductResource(
  root: string,
  resourceId: string,
  value: unknown,
  access: ProductCatalogAccess = localAccess,
) {
  parse(id, resourceId);
  const given = parse(resourcePatchSchema, value);
  return mutate(
    root,
    given.requestId,
    'resource.update:' + resourceId,
    given,
    access,
    async (index, actor, directory) => {
      const head = findHead(index, 'resource', resourceId);
      const current = await atHead(root, directory, 'resource', head);
      if (current.kind !== 'resource')
        return fail(500, 'invalid_store', 'Resource revision is inconsistent.');
      checkRevision(current.record.revision, given.expectedRevision);
      // A Git-sourced version retains the original entry bytes and provenance.
      // Ordinary metadata edits must never silently detach or falsify that binding.
      if (
        current.record.gitSkillSource &&
        (['type', 'skillName', 'description', 'content', 'skillFiles'] as const).some(
          (key) =>
            Object.hasOwn(given.changes, key) &&
            canonical(given.changes[key]) !== canonical(current.record[key]),
        )
      )
        fail(
          409,
          'conflict',
          'The Git Skill package is source-owned. Import a reviewed commit to change its package bytes; edit only catalog metadata here.',
        );
      const resource = await resolveResourceOwner(
        root,
        productResourceSchema.parse({
          ...current.record,
          ...given.changes,
          revision: current.record.revision + 1,
          updatedAt: new Date().toISOString(),
          updatedBy: actor,
        }),
        access,
        current.record,
      );
      await validateResource(
        root,
        resource,
        await projectsFrom(root, directory, index),
        access,
        current.record,
      );
      return {
        primaryId: resource.id,
        changes: [{ kind: 'resource', id: resource.id, previous: head, record: resource }],
      };
    },
    async (actor) => {
      if (!canEditProductResource(actor, await readProductResource(root, resourceId, access)))
        fail(
          403,
          'forbidden',
          'Only the resource author, assigned maintainer, or a team maintainer can edit this resource.',
        );
    },
  );
}
/** Apply the reviewed replacement through the same catalog transaction.
 * Private task/review contents are never copied into the published resource;
 * only the explicit replacement body becomes its next version. */
export async function applyProductResourceImprovement(root: string, value: unknown) {
  const given = parse(resourceImprovementApplySchema, value);
  const { previewDigest, ...input } = given;
  const guard = async (current: ProductResource) => {
    const { planResourceImprovement } = await import('./resource-learning.js');
    const plan = await planResourceImprovement(root, input, current);
    if (plan.previewDigest !== previewDigest)
      fail(
        409,
        'conflict',
        'Resource improvement preview changed. Review the exact original version again.',
      );
  };
  return mutate(
    root,
    input.requestId,
    'resource.improve:' + input.resourceId,
    given,
    localAccess,
    async (index, actor, directory) => {
      const head = findHead(index, 'resource', input.resourceId);
      const current = await atHead(root, directory, 'resource', head);
      if (current.kind !== 'resource')
        return fail(500, 'invalid_store', 'Resource revision is inconsistent.');
      await guard(current.record);
      const resource = productResourceSchema.parse({
        ...current.record,
        content: input.content,
        revision: current.record.revision + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      await validateResource(
        root,
        resource,
        await projectsFrom(root, directory, index),
        localAccess,
        current.record,
      );
      return {
        primaryId: resource.id,
        changes: [{ kind: 'resource', id: resource.id, previous: head, record: resource }],
      };
    },
    async (actor) => {
      if (
        !canEditProductResource(
          actor,
          await readProductResource(root, input.resourceId, localAccess),
        )
      )
        fail(403, 'forbidden', 'The original owner must review this improvement.');
    },
    async () => guard(await readProductResource(root, input.resourceId, localAccess)),
  );
}
// Keep the future catalog mutation identity private; a contributor must not
// be able to reserve the acceptance request ID using an unrelated mutation.
const storedContributionSchema = teamResourceContributionEnvelopeSchema.extend({
  acceptanceRequestId: id,
  storageDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
type ContributionEnvelope = z.infer<typeof storedContributionSchema>;
type TeamAccess = Extract<ProductCatalogAccess, { mode: 'team' }>;
const rejectionSchema = z.strictObject({
  version: z.literal(1),
  proposalDigest: z.string().regex(/^[a-f0-9]{64}$/),
  actor: actorSchema,
  createdAt: z.string().datetime(),
  reason: safeText(4096).min(1),
});
async function contributionIdentity(root: string, access: ProductCatalogAccess) {
  if (access.mode !== 'team')
    return fail(403, 'forbidden', 'Team contributions belong to an authenticated team catalog.');
  const actual = await getTeamCatalogIdentity(root, access.credential);
  if (actual.catalogSpace !== access.space)
    return fail(403, 'forbidden', 'The selected team catalog identity changed.');
  const member = actual.identity.member;
  return {
    access: access as TeamAccess,
    teamId: actual.identity.workspace.id,
    actor: { id: member.id, name: member.name, role: member.role } as ProductCatalogActor,
    directory: catalogDirectory(actual.catalogSpace),
  };
}
function contributionPath(
  directory: string,
  resourceId: string,
  proposalId: string,
  kind: 'proposal' | 'rejection',
) {
  return (
    directory +
    '/contributions/' +
    parse(id, resourceId) +
    '/' +
    parse(id, proposalId) +
    '.' +
    kind +
    '.json'
  );
}
async function optionalContribution(
  root: string,
  scope: Pick<Awaited<ReturnType<typeof contributionIdentity>>, 'teamId' | 'directory'>,
  resourceId: string,
  proposalId: string,
) {
  let bytes;
  try {
    bytes = await readPrivate(
      root,
      contributionPath(scope.directory, resourceId, proposalId, 'proposal'),
    );
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
  const value = stored(storedContributionSchema, bytes);
  const { storageDigest, ...privateBinding } = value;
  if (
    value.proposal.teamId !== scope.teamId ||
    value.proposal.input.resourceId !== resourceId ||
    value.proposal.input.id !== proposalId ||
    value.digest !== sha256(canonical(value.proposal)) ||
    storageDigest !== sha256(canonical(privateBinding))
  )
    return fail(500, 'invalid_store', 'The original contribution identity is inconsistent.');
  return value;
}
async function contribution(
  root: string,
  scope: Pick<Awaited<ReturnType<typeof contributionIdentity>>, 'teamId' | 'directory'>,
  resourceId: string,
  proposalId: string,
) {
  const result = await optionalContribution(root, scope, resourceId, proposalId);
  if (!result) return fail(404, 'not_found', 'No such contribution in the selected team resource.');
  return result;
}
async function contributionRejection(
  root: string,
  scope: Pick<Awaited<ReturnType<typeof contributionIdentity>>, 'teamId' | 'directory'>,
  value: ContributionEnvelope,
) {
  const input = value.proposal.input;
  try {
    const rejection = stored(
      rejectionSchema,
      await readPrivate(
        root,
        contributionPath(scope.directory, input.resourceId, input.id, 'rejection'),
      ),
    );
    if (rejection.proposalDigest !== value.digest)
      return fail(
        500,
        'invalid_store',
        'The contribution rejection does not match its original proposal.',
      );
    return rejection;
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
const contributionOperation = (value: ContributionEnvelope) =>
  'resource.contribution.accept:' + value.proposal.input.id;
const acceptanceInput = (value: ContributionEnvelope) => ({
  decision: 'accept',
  proposalDigest: value.digest,
});
async function contributionState(
  root: string,
  scope: Pick<Awaited<ReturnType<typeof contributionIdentity>>, 'teamId' | 'directory'>,
  value: ContributionEnvelope,
) {
  const input = value.proposal.input;
  const saved = await transaction(root, scope.directory, value.acceptanceRequestId);
  let accepted = null,
    reserved = false;
  if (saved) {
    const change = saved.changes[0];
    if (
      saved.inputDigest !==
        sha256(
          canonical({ operation: contributionOperation(value), input: acceptanceInput(value) }),
        ) ||
      saved.changes.length !== 1 ||
      saved.primaryId !== input.resourceId ||
      change?.kind !== 'resource' ||
      change.id !== input.resourceId ||
      change.previous?.revision !== input.expectedRevision ||
      change.record.revision !== input.expectedRevision + 1 ||
      change.record.content !== input.content
    )
      return fail(
        500,
        'invalid_store',
        'The original contribution transaction has an inconsistent identity.',
      );
    const previous = await atHead(root, scope.directory, 'resource', change.previous);
    if (
      previous.kind !== 'resource' ||
      productResourceDigest(previous.record) !== input.expectedDigest
    )
      return fail(
        500,
        'invalid_store',
        'The contribution transaction base does not match the reviewed version.',
      );
    const { index } = await loadIndex(root, scope.directory);
    if (await committed(root, scope.directory, index, saved))
      accepted = {
        requestId: saved.requestId,
        resourceId: change.id,
        revision: change.record.revision,
        digest: productResourceDigest(change.record),
        actor: saved.actor,
      };
    else reserved = true;
  }
  const rejection = await contributionRejection(root, scope, value);
  if (accepted && rejection)
    return fail(500, 'invalid_store', 'The contribution contains conflicting final decisions.');
  return {
    state: accepted
      ? ('accepted' as const)
      : rejection
        ? ('rejected' as const)
        : reserved
          ? ('reserved' as const)
          : ('pending' as const),
    accepted,
    rejected: rejection
      ? { actor: rejection.actor, createdAt: rejection.createdAt, reason: rejection.reason }
      : null,
  };
}
function contributionStale(current: ProductResource, input: TeamResourceContributionInput) {
  return (
    current.status !== 'active' ||
    !['knowledge', 'skill'].includes(current.type) ||
    Boolean(current.gitSkillSource) ||
    current.revision !== input.expectedRevision ||
    productResourceDigest(current) !== input.expectedDigest
  );
}
function validateContributionCandidate(
  current: ProductResource,
  input: TeamResourceContributionInput,
) {
  if (current.id !== input.resourceId || contributionStale(current, input))
    fail(
      409,
      'conflict',
      'Review the exact active manually maintained resource again; the contribution base changed or is unsupported.',
    );
  if (input.content === current.content)
    fail(400, 'invalid_request', 'The proposed resource body is unchanged.');
  const candidate = productResourceSchema.parse({
    ...current,
    content: input.content,
    revision: current.revision + 1,
  });
  if (candidate.type === 'skill')
    buildProductResourceSkillFiles(candidate, productResourceDigest(candidate));
  return candidate;
}
async function contributionView(
  root: string,
  scope: Awaited<ReturnType<typeof contributionIdentity>>,
  value: ContributionEnvelope,
  resource: ProductResource,
) {
  const state = await contributionState(root, scope, value);
  return teamResourceContributionViewSchema.parse({
    proposal: value.proposal,
    digest: value.digest,
    ...state,
    stale: contributionStale(resource, value.proposal.input),
    canDecide:
      canEditProductResource(scope.actor, resource) &&
      (state.state === 'pending' || state.state === 'reserved'),
  });
}
/** Read and list do not create a record. Only active authenticated team members
 * see the explicitly shared candidate. Private local evidence is not a field. */
export async function readTeamResourceContribution(
  root: string,
  resourceId: string,
  proposalId: string,
  access: ProductCatalogAccess,
) {
  const scope = await contributionIdentity(root, access);
  const resource = await readProductResource(root, parse(id, resourceId), scope.access);
  return contributionView(
    root,
    scope,
    await contribution(root, scope, resourceId, proposalId),
    resource,
  );
}
export async function listTeamResourceContributions(
  root: string,
  resourceId: string,
  access: ProductCatalogAccess,
) {
  const scope = await contributionIdentity(root, access);
  const resource = await readProductResource(root, parse(id, resourceId), scope.access);
  const values: ContributionEnvelope[] = [];
  let scanned = 0,
    issueCount = 0,
    truncated = false;
  try {
    const folder = scope.directory + '/contributions/' + resourceId;
    const postgres = await selectedTeamPostgres(root);
    const entries = postgres
      ? (await listPostgresTeamRecords(root, postgres, folder + '/')).map((key) => ({
          name: key.slice(folder.length + 1),
          isFile: () => true,
        }))
      : await opendir(await boundedPath(root, folder));
    for await (const entry of entries) {
      if (++scanned > 128) {
        truncated = true;
        break;
      }
      if (entry.name.endsWith('.rejection.json')) continue;
      const match = /^([a-f0-9-]{36})\.proposal\.json$/.exec(entry.name);
      if (!entry.isFile() || !match) {
        issueCount++;
        continue;
      }
      try {
        values.push(await contribution(root, scope, resourceId, match[1]!));
      } catch {
        issueCount++;
      }
    }
  } catch (error) {
    if (!absent(error)) throw error;
  }
  values.sort(
    (a, b) =>
      b.proposal.createdAt.localeCompare(a.proposal.createdAt) ||
      b.proposal.input.id.localeCompare(a.proposal.input.id),
  );
  const items = [];
  // Full candidates can be 48 KiB, so list a small bounded window of records.
  for (const value of values.slice(0, 12)) {
    try {
      items.push(await contributionView(root, scope, value, resource));
    } catch {
      issueCount++;
    }
  }
  return {
    items,
    issueCount,
    truncated: truncated || values.length > 12,
    canSubmit:
      scope.actor.role !== 'viewer' &&
      resource.status === 'active' &&
      ['knowledge', 'skill'].includes(resource.type) &&
      !resource.gitSkillSource,
  };
}
export async function submitTeamResourceContribution(
  root: string,
  value: unknown,
  access: ProductCatalogAccess,
) {
  root = await realpath(root);
  const input = parse(teamResourceContributionInputSchema, value);
  return catalogLock(root, async () => {
    const scope = await contributionIdentity(root, access);
    if (scope.actor.role === 'viewer')
      return fail(403, 'forbidden', 'Read-only members cannot submit resource contributions.');
    const resource = await readProductResource(root, input.resourceId, scope.access);
    const old = await optionalContribution(root, scope, input.resourceId, input.id);
    if (old) {
      if (
        old.proposal.author.id !== scope.actor.id ||
        canonical(old.proposal.input) !== canonical(input)
      )
        return fail(
          409,
          'request_conflict',
          'This contribution ID belongs to different input or another member.',
        );
      return contributionView(root, scope, old, resource);
    }
    validateContributionCandidate(resource, input);
    const proposal = {
      version: 1 as const,
      teamId: scope.teamId,
      input,
      author: scope.actor,
      createdAt: new Date().toISOString(),
    };
    const privateBinding = {
      proposal,
      digest: sha256(canonical(proposal)),
      acceptanceRequestId: randomUUID(),
    };
    const envelope = storedContributionSchema.parse({
      ...privateBinding,
      storageDigest: sha256(canonical(privateBinding)),
    });
    const directory = scope.directory + '/contributions/' + input.resourceId;
    if (!(await selectedTeamPostgres(root)))
      for (const relative of [scope.directory, scope.directory + '/contributions', directory]) {
        await mkdir(await boundedPath(root, relative, true), { recursive: true, mode: 0o700 });
        const info = await lstat(await boundedPath(root, relative));
        const uid = process.getuid?.();
        if (!info.isDirectory() || info.mode & 0o077 || (uid !== undefined && info.uid !== uid))
          return fail(
            500,
            'invalid_store',
            'Use private directories for team contribution records.',
          );
      }
    await createCatalogRecord(
      root,
      contributionPath(scope.directory, input.resourceId, input.id, 'proposal'),
      JSON.stringify(envelope) + '\n',
    );
    await syncCatalogDirectory(root, directory);
    await syncCatalogDirectory(root, scope.directory + '/contributions');
    return contributionView(root, scope, envelope, resource);
  });
}
export async function decideTeamResourceContribution(
  root: string,
  resourceId: string,
  proposalId: string,
  value: unknown,
  access: ProductCatalogAccess,
) {
  root = await realpath(root);
  const given = parse(teamResourceContributionDecisionSchema, value);
  const check = async () => {
    const scope = await contributionIdentity(root, access);
    const resource = await readProductResource(root, resourceId, scope.access);
    if (!canEditProductResource(scope.actor, resource))
      return fail(
        403,
        'forbidden',
        'Only the original resource owner or team maintainer can decide a contribution.',
      );
    const selected = await contribution(root, scope, resourceId, proposalId);
    if (selected.digest !== given.proposalDigest)
      return fail(409, 'conflict', 'Read the original contribution digest before deciding.');
    return { scope, resource, selected };
  };
  if (given.decision === 'reject') {
    return catalogLock(root, async () => {
      const { scope, resource, selected } = await check(),
        state = await contributionState(root, scope, selected);
      if (state.state === 'accepted')
        return fail(409, 'conflict', 'The contribution already produced a catalog version.');
      if (state.state === 'rejected') {
        const old = state.rejected!;
        if (old.actor.id !== scope.actor.id || old.reason !== given.reason)
          return fail(409, 'conflict', 'The original rejection is already recorded.');
      } else {
        const rejected = rejectionSchema.parse({
          version: 1,
          proposalDigest: selected.digest,
          actor: scope.actor,
          createdAt: new Date().toISOString(),
          reason: given.reason,
        });
        await createCatalogRecord(
          root,
          contributionPath(scope.directory, resourceId, proposalId, 'rejection'),
          JSON.stringify(rejected) + '\n',
        );
        await syncCatalogDirectory(root, scope.directory + '/contributions/' + resourceId);
      }
      return contributionView(root, scope, selected, resource);
    });
  }
  const initial = await check(),
    selected = initial.selected;
  const prior = await contributionState(root, initial.scope, selected);
  if (prior.state === 'accepted')
    return contributionView(root, initial.scope, selected, initial.resource);
  if (prior.state === 'rejected')
    return fail(409, 'conflict', 'The contribution was rejected and cannot be accepted.');
  const input = selected.proposal.input;
  const guard = async () => {
    const actual = await check();
    if (
      actual.selected.storageDigest !== selected.storageDigest ||
      (await contributionRejection(root, actual.scope, selected))
    )
      return fail(409, 'conflict', 'The contribution changed or was rejected.');
    validateContributionCandidate(actual.resource, input);
  };
  await mutate(
    root,
    selected.acceptanceRequestId,
    contributionOperation(selected),
    acceptanceInput(selected),
    access,
    async (index, actor, directory) => {
      const head = findHead(index, 'resource', input.resourceId);
      const current = await atHead(root, directory, 'resource', head);
      if (current.kind !== 'resource')
        return fail(500, 'invalid_store', 'Contribution resource is inconsistent.');
      const candidate = validateContributionCandidate(current.record, input);
      const resource = productResourceSchema.parse({
        ...candidate,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      await validateResource(
        root,
        resource,
        await projectsFrom(root, directory, index),
        access,
        current.record,
      );
      return {
        primaryId: resource.id,
        changes: [{ kind: 'resource', id: resource.id, previous: head, record: resource }],
      };
    },
    async (actor) => {
      const actual = await check();
      if (actor.id !== actual.scope.actor.id)
        return fail(403, 'forbidden', 'Contribution decision actor changed.');
    },
    guard,
  );
  return readTeamResourceContribution(root, resourceId, proposalId, access);
}
/** Validate complete history, including uncommitted original reservations.
 * Neither importing a receipt nor retaining a pending request publishes it. */
function auditCatalogHistory(index: Index, all: ReadonlyMap<string, Transaction>) {
  const lookup = (kind: 'project' | 'resource', head: Head) => {
    const change = all
      .get(head.requestId)
      ?.changes.find((change) => change.kind === kind && change.id === head.id);
    if (!change || change.record.revision !== head.revision)
      return fail(500, 'invalid_store', 'Catalog history references a missing revision.');
    return change;
  };
  const reached = new Map<string, Set<string>>();
  for (const kind of ['project', 'resource'] as const) {
    for (const head of kind === 'project' ? index.projects : index.resources) {
      let current: Head | null = head;
      while (current) {
        const saved = lookup(kind, current);
        const visits = reached.get(current.requestId) ?? new Set<string>(),
          key = kind + ':' + current.id;
        if (visits.has(key))
          return fail(500, 'invalid_store', 'Repeated catalog history identity.');
        visits.add(key);
        reached.set(current.requestId, visits);
        current = saved.previous;
      }
    }
  }
  for (const [requestId, saved] of all) {
    for (const change of saved.changes) if (change.previous) lookup(change.kind, change.previous);
    const visits = reached.get(requestId);
    if (visits && visits.size !== saved.changes.length)
      return fail(500, 'invalid_store', 'Incomplete atomic catalog transaction.');
  }
  if (reached.size !== index.revision)
    return fail(
      500,
      'invalid_store',
      'Catalog head revision does not match its committed transactions.',
    );
  return { lookup, reached };
}

const MIGRATION_REQUEST_LIMIT = 4096;
const MIGRATION_BYTES_LIMIT = 128 * 1024 * 1024;
/** Read only the original local JSON authority, not team namespaces or a
 * mixture of old and new catalog records. Every original byte is preserved. */
async function legacyCatalogSnapshot(root: string) {
  const directory = LOCAL_CATALOG_DIRECTORY;
  let originalIndex: Buffer | null = null;
  try {
    originalIndex = await readPrivate(root, directory + '/index.json');
  } catch (error) {
    if (!absent(error)) throw error;
  }
  const bytes = originalIndex ?? Buffer.from(JSON.stringify(emptyIndex()) + '\n');
  const index = parseIndex(bytes);
  const originals = new Map<string, Buffer>();
  const parsed = new Map<string, Transaction>();
  let totalBytes = bytes.length;
  let path: string | null = null;
  try {
    path = await boundedPath(root, directory + '/transactions');
  } catch (error) {
    if (!absent(error)) throw error;
  }
  if (path) {
    const info = await lstat(path);
    const uid = process.getuid?.();
    if (!info.isDirectory() || info.mode & 0o077 || (uid !== undefined && info.uid !== uid))
      fail(500, 'invalid_store', 'The original catalog transaction directory must be private.');
    for await (const entry of await opendir(path)) {
      if (originals.size >= MIGRATION_REQUEST_LIMIT)
        fail(413, 'too_large', 'The original catalog exceeds the migration request limit.');
      const requestId = entry.name.endsWith('.json') ? entry.name.slice(0, -5) : '';
      if (!entry.isFile() || !id.safeParse(requestId).success)
        fail(
          500,
          'invalid_store',
          'The original catalog contains an unexpected transaction entry.',
        );
      const raw = await readPrivate(root, directory + '/transactions/' + entry.name);
      totalBytes += raw.length;
      if (totalBytes > MIGRATION_BYTES_LIMIT)
        fail(413, 'too_large', 'The original catalog exceeds the migration byte limit.');
      const value = parseTransaction(requestId, raw);
      if (value.actor.id !== 'local')
        fail(500, 'invalid_store', 'A local catalog receipt has a different owner.');
      originals.set(requestId, raw);
      parsed.set(requestId, value);
    }
  }
  const { reached } = auditCatalogHistory(index, parsed);
  const inventory = [...originals]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, raw]) => [key, sha256(raw)]);
  const migrationDigest = sha256(
    canonical({
      version: 1,
      root,
      index: originalIndex ? sha256(originalIndex) : null,
      transactions: inventory,
    }),
  );
  return {
    snapshot: { index: bytes, transactions: originals, migrationDigest },
    summary: {
      revision: index.revision,
      projects: index.projects.length,
      resources: index.resources.length,
      committed: reached.size,
      reserved: originals.size - reached.size,
      originalBytes: totalBytes,
    },
  };
}

export async function previewLocalCatalogMigration(root: string) {
  root = await realpath(root);
  if (await selectedTeamPostgres(root))
    fail(409, 'conflict', 'A PostgreSQL team has no local catalog to migrate.');
  const authority = await catalogAuthority(root);
  if (authority.state === 'sqlite')
    return {
      state: 'sqlite' as const,
      migrationDigest: authority.marker.migrationDigest,
      applied: true,
      summary: null,
    };
  const { snapshot, summary } = await legacyCatalogSnapshot(root);
  if (
    authority.state === 'pending' &&
    authority.marker.migrationDigest !== snapshot.migrationDigest
  )
    fail(409, 'conflict', 'The original catalog changed after its migration intent was saved.');
  return {
    state: authority.state,
    migrationDigest: snapshot.migrationDigest,
    applied: false,
    summary,
  };
}
export async function applyLocalCatalogMigration(root: string, expectedDigest: string) {
  root = await realpath(root);
  if (await selectedTeamPostgres(root))
    fail(409, 'conflict', 'A PostgreSQL team has no local catalog to migrate.');
  parse(z.string().regex(/^[a-f0-9]{64}$/), expectedDigest);
  try {
    return await withLock(root, async () => {
      const authority = await catalogAuthority(root);
      if (authority.state === 'sqlite') {
        if (authority.marker.migrationDigest !== expectedDigest)
          fail(409, 'conflict', 'The selected catalog migration digest differs.');
        await recoverSqliteCatalog(authority.database);
        return {
          state: 'sqlite' as const,
          migrationDigest: expectedDigest,
          applied: true,
          replayed: true,
        };
      }
      const { snapshot } = await legacyCatalogSnapshot(root);
      if (snapshot.migrationDigest !== expectedDigest)
        fail(409, 'conflict', 'The original catalog changed. Review a new migration preview.');
      const applied = await activateSqliteCatalog(root, snapshot, async () => {
        if ((await legacyCatalogSnapshot(root)).snapshot.migrationDigest !== expectedDigest)
          fail(409, 'conflict', 'The original catalog changed during migration.');
      });
      return {
        state: 'sqlite' as const,
        migrationDigest: expectedDigest,
        applied: true,
        replayed: !applied,
      };
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Another clinx writer holds'))
      fail(
        423,
        'busy',
        'Another workspace writer is active. Stop the existing writer before migrating.',
      );
    throw error;
  }
}

/** Audit the actual catalog owner records without authentication bypass in
 * HTTP or rewriting any reservation. All heads and atomic changes are checked
 * against the same read-only snapshot. */
export async function auditTeamBackupCatalog(
  root: string,
  teamId: string,
  files: readonly string[],
) {
  const directory = catalogDirectory(id.parse(teamId)),
    scope = { teamId, directory };
  const { index } = await loadIndex(root, directory);
  const all = new Map<string, Transaction>();
  for (const file of files) {
    const prefix = directory + '/transactions/';
    if (!file.startsWith(prefix)) continue;
    const requestId = id.parse(file.slice(prefix.length, -5));
    const saved = await transaction(root, directory, requestId);
    if (!saved || !saved.changes.some((change) => change.id === saved.primaryId))
      return fail(500, 'invalid_store', 'Invalid catalog transaction in backup.');
    all.set(requestId, saved);
  }
  const { lookup, reached } = auditCatalogHistory(index, all);
  const proposals = new Set(
    files.filter(
      (file) => file.startsWith(directory + '/contributions/') && file.endsWith('.proposal.json'),
    ),
  );
  const contributions = { pending: 0, reserved: 0, accepted: 0, rejected: 0 };
  for (const file of files) {
    if (
      file.startsWith(directory + '/contributions/') &&
      file.endsWith('.rejection.json') &&
      !proposals.has(file.replace(/\.rejection\.json$/, '.proposal.json'))
    )
      return fail(500, 'invalid_store', 'Contribution rejection has no original proposal.');
  }
  for (const file of proposals) {
    const [resourceId, name] = file.slice((directory + '/contributions/').length).split('/');
    const value = await contribution(
      root,
      scope,
      id.parse(resourceId),
      id.parse(name?.slice(0, -'.proposal.json'.length)),
    );
    const current = index.resources.find((head) => head.id === resourceId);
    if (!current) return fail(500, 'invalid_store', 'Contribution resource is missing.');
    let base: Head | null = current;
    while (base && base.revision > value.proposal.input.expectedRevision)
      base = lookup('resource', base).previous;
    const original = base ? lookup('resource', base) : null;
    if (
      !base ||
      base.revision !== value.proposal.input.expectedRevision ||
      original?.kind !== 'resource' ||
      productResourceDigest(original.record) !== value.proposal.input.expectedDigest
    )
      return fail(500, 'invalid_store', 'Contribution historical base is missing.');
    const observed = await contributionState(root, scope, value);
    contributions[observed.state]++;
  }
  return {
    revision: index.revision,
    projects: index.projects.length,
    resources: index.resources.length,
    committed: reached.size,
    reserved: all.size - reached.size,
    contributions,
  };
}

/** Plan one immutable source package against the selected current catalog
 * version. Repository paths stay local to the reviewed input, not the resource. */
async function gitSkillImportPlan(
  root: string,
  input: GitSkillImportInput,
  previous?: ProductResource,
) {
  root = await realpath(root);
  if (input.target) {
    if (
      !previous ||
      previous.id !== input.target.resourceId ||
      previous.revision !== input.target.expectedRevision ||
      productResourceDigest(previous) !== input.target.expectedDigest
    )
      fail(
        409,
        'conflict',
        'The selected Git Skill resource changed. Review the current version first.',
      );
    if (!previous.gitSkillSource || previous.type !== 'skill' || previous.status !== 'active')
      fail(
        409,
        'invalid_binding',
        'Only an active Git-sourced Skill can be refreshed from a commit.',
      );
  }
  const selected = await readGitSkillSource(input.repository, input.commit, input.path).catch(
    (error: unknown) =>
      fail(
        400,
        'invalid_request',
        error instanceof Error
          ? error.message.slice(0, 2048)
          : 'Unable to inspect the selected local Git package.',
      ),
  );
  if (
    previous &&
    (selected.skillName !== previous.skillName ||
      selected.gitSkillSource.path !== previous.gitSkillSource?.path)
  )
    fail(
      409,
      'invalid_binding',
      'The selected package name or directory differs from the existing Git Skill. Import it as a separate resource.',
    );
  const fields = productResourceFieldsSchema.parse({
    type: 'skill',
    name: input.title ?? previous?.name ?? selected.skillName,
    description: selected.description,
    skillName: selected.skillName,
    content: selected.content,
    skillFiles: selected.skillFiles,
    owner: previous?.owner ?? '',
    ownerMemberId: previous?.ownerMemberId ?? null,
    defaultUse: previous?.defaultUse ?? 'method',
    url: input.url ?? previous?.url ?? '',
    projectIds: previous?.projectIds ?? [],
    tags: previous?.tags ?? [],
    reviewDueAt: previous?.reviewDueAt ?? null,
  });
  // Validate the actual native distribution, including exact entry/header and
  // package-relative references, before authorizing any catalog mutation.
  const packageFields = { ...fields, gitSkillSource: selected.gitSkillSource };
  buildProductResourceSkillFiles(
    {
      ...packageFields,
      id: previous?.id ?? input.requestId,
      revision: (previous?.revision ?? 0) + 1,
    },
    selected.gitSkillSource.bundleDigest,
  );
  const previousVersion = previous
    ? {
        id: previous.id,
        revision: previous.revision,
        digest: productResourceDigest(previous),
        commit: previous.gitSkillSource!.commit,
        bundleDigest: previous.gitSkillSource!.bundleDigest,
      }
    : null;
  const previewDigest = sha256(
    canonical({
      version: 1,
      root,
      input,
      repositoryRoot: selected.repositoryRoot,
      previous: previousVersion,
      packageFields,
    }),
  );
  return {
    workspaceRoot: root,
    repositoryRoot: selected.repositoryRoot,
    requestId: input.requestId,
    previous: previousVersion,
    proposedRevision: (previous?.revision ?? 0) + 1,
    resource: packageFields,
    files: selected.files,
    previewDigest,
    applied: false as const,
    installed: false as const,
    executed: false as const,
  };
}
export async function previewProductGitSkill(root: string, value: unknown) {
  const input = parse(gitSkillImportInputSchema, value);
  return gitSkillImportPlan(
    root,
    input,
    input.target ? await readProductResource(root, input.target.resourceId) : undefined,
  );
}
export async function applyProductGitSkill(root: string, value: unknown) {
  const given = parse(gitSkillImportApplySchema, value);
  const { previewDigest, ...input } = given;
  // Reuse the same durable catalog request journal, including committed and
  // reserved outcomes. A repeated original request is checked before opening
  // the Git source, so a lost response can be recovered even if it disappeared.
  return mutate(
    root,
    input.requestId,
    'resource.import-git',
    given,
    localAccess,
    async (index, actor, directory) => {
      const head = input.target ? findHead(index, 'resource', input.target.resourceId) : null;
      const change = head ? await atHead(root, directory, 'resource', head) : null;
      if (change && change.kind !== 'resource')
        return fail(500, 'invalid_store', 'Resource revision is inconsistent.');
      const prior = change?.record;
      const plan = await gitSkillImportPlan(root, input, prior);
      if (plan.previewDigest !== previewDigest)
        fail(
          409,
          'conflict',
          'The Git Skill import preview changed. Review the exact source and target again.',
        );
      const now = new Date().toISOString();
      const resource = await resolveResourceOwner(
        root,
        productResourceSchema.parse({
          ...plan.resource,
          id: prior?.id ?? randomUUID(),
          status: 'active',
          revision: plan.proposedRevision,
          createdAt: prior?.createdAt ?? now,
          updatedAt: now,
          createdBy: prior?.createdBy ?? actor,
          updatedBy: actor,
        }),
        localAccess,
        prior,
      );
      await validateResource(
        root,
        resource,
        await projectsFrom(root, directory, index),
        localAccess,
        prior,
      );
      return {
        primaryId: resource.id,
        changes: [{ kind: 'resource', id: resource.id, previous: head, record: resource }],
      };
    },
  );
}

async function assignCreatedProductWork(
  root: string,
  given: z.infer<typeof initialAssignmentSchema>,
  access: ProductCatalogAccess,
) {
  if (access.mode !== 'team')
    return fail(403, 'forbidden', 'An initial team assignment requires a team member.');
  return mutate(
    root,
    given.requestId,
    'work.assign-created',
    given,
    access,
    async (index, actor, directory) => {
      await validateWork(root, given.workId, access);
      const projects = await projectsFrom(root, directory, index);
      const destination = projects.find((project) => project.id === given.projectId);
      if (!destination) return fail(404, 'not_found', 'Destination project not found.');
      if (destination.status !== 'active')
        fail(409, 'conflict', 'Restore the archived project before assigning work.');
      if (projects.some((project) => project.workIds.includes(given.workId)))
        fail(409, 'assignment_conflict', 'This requirement is already assigned to a project.');
      const project: ProductProject = {
        ...destination,
        workIds: [...destination.workIds, given.workId],
        revision: destination.revision + 1,
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      };
      return {
        primaryId: project.id,
        changes: [
          {
            kind: 'project' as const,
            id: project.id,
            previous: findHead(index, 'project', project.id),
            record: project,
          },
        ],
      };
    },
    async (actor) => {
      if (actor.role !== 'maintainer' && actor.role !== 'contributor')
        fail(403, 'forbidden', 'Only a contributor can assign their newly created requirement.');
      const receipt = await getTeamRequestReceipt(
        root,
        access.credential,
        given.workId,
        given.creationRequestId,
      );
      if (
        receipt.operation !== 'created' ||
        receipt.revision !== 1 ||
        receipt.actorId !== actor.id ||
        receipt.requirementId !== given.workId ||
        receipt.requestId !== given.creationRequestId
      )
        fail(
          403,
          'forbidden',
          'The original creation receipt must belong to this member and requirement.',
        );
    },
  );
}

export async function assignProductWork(
  root: string,
  value: unknown,
  access: ProductCatalogAccess = localAccess,
) {
  const initial = initialAssignmentSchema.safeParse(value);
  if (initial.success) return assignCreatedProductWork(root, initial.data, access);
  const given = parse(assignmentSchema, value);
  return mutate(
    root,
    given.requestId,
    'work.assign',
    given,
    access,
    async (index, actor, directory) => {
      await validateWork(root, given.workId, access);
      const all = await projectsFrom(root, directory, index);
      const destination = all.find((project) => project.id === given.projectId);
      if (!destination) return fail(404, 'not_found', 'Destination project not found.');
      if (destination.status !== 'active')
        fail(409, 'conflict', 'Restore the archived project before assigning work.');
      checkRevision(destination.revision, given.expectedRevision);
      const previous = all.find((project) => project.workIds.includes(given.workId));
      if (
        previous?.id !== given.projectId &&
        previous &&
        (given.previousProjectId !== previous.id ||
          given.expectedPreviousRevision !== previous.revision)
      )
        fail(
          409,
          'assignment_conflict',
          'Moving work requires the current revision of both projects.',
        );
      if (
        given.previousProjectId &&
        (!previous || previous.id !== given.previousProjectId || previous.id === destination.id)
      )
        fail(409, 'assignment_conflict', 'The previous project no longer owns this work.');
      const now = new Date().toISOString();
      const project: ProductProject = {
        ...destination,
        workIds: [...new Set([...destination.workIds, given.workId])],
        revision: destination.revision + 1,
        updatedAt: now,
        updatedBy: actor,
      };
      const changes: Change[] = [
        {
          kind: 'project',
          id: project.id,
          previous: findHead(index, 'project', project.id),
          record: project,
        },
      ];
      if (previous && previous.id !== destination.id) {
        changes.push({
          kind: 'project',
          id: previous.id,
          previous: findHead(index, 'project', previous.id),
          record: {
            ...previous,
            workIds: previous.workIds.filter((taskId) => taskId !== given.workId),
            revision: previous.revision + 1,
            updatedAt: now,
            updatedBy: actor,
          },
        });
      }
      return {
        primaryId: project.id,
        ...(previous && previous.id !== destination.id ? { previousProjectId: previous.id } : {}),
        changes,
      };
    },
  );
}

export async function inspectProductRequest(
  root: string,
  requestId: string,
  access: ProductCatalogAccess = localAccess,
) {
  parse(id, requestId);
  const actor = await identity(root, access);
  const directory = catalogDirectory(access.mode === 'team' ? access.space : null);
  const saved = await transaction(root, directory, requestId);
  if (!saved || saved.actor.id !== actor.id)
    return fail(404, 'not_found', 'No saved request exists for this member and request ID.');
  const { index } = await loadIndex(root, directory);
  if (!(await committed(root, directory, index, saved))) return { state: 'not_committed' as const };
  return { state: 'committed' as const, result: resultOf(saved, true) };
}
