import {
  assignProductWork,
  createProductProject,
  createProductResource,
  previewProductGitSkill,
  applyProductGitSkill,
  inspectProductRequest,
  readProductCatalog,
  readProductProject,
  readProductProjectHistory,
  readProductResourceDetail,
  listProductResources,
  listProductProjectSummaries,
  readProductResourceHistory,
  updateProductProject,
  updateProductResource,
  submitTeamResourceContribution,
  listTeamResourceContributions,
  readTeamResourceContribution,
  decideTeamResourceContribution,
  type ProductCatalogAccess,
} from './product-catalog.js';
import { TeamStoreError } from './team-store.js';
import { productResourceQuerySchema, productProjectSummaryQuerySchema } from './schema.js';
import { exportProductResourceSkill, ProductResourceSkillError } from './product-resource-skill.js';

export type ProductCatalogReply = { status: number; body: unknown };
export type ProductCatalogRequest = {
  root: string;
  method: string;
  pathname: string;
  searchParams?: URLSearchParams;
  body?: unknown;
  access?: ProductCatalogAccess;
  allowWrites: boolean;
};
const response = (body: unknown, status = 200): ProductCatalogReply => ({ status, body });
function denyWrite(request: ProductCatalogRequest) {
  if (!request.allowWrites)
    throw new TeamStoreError(403, 'forbidden', 'Editing is not enabled for this product session.');
}
export function productProjectSummaryQuery(params: URLSearchParams | undefined) {
  const values: Record<string, unknown> = {};
  for (const [key, value] of params ?? new URLSearchParams()) {
    if (!['limit', 'after'].includes(key) || key in values)
      throw new TeamStoreError(
        400,
        'invalid_request',
        'Unknown or repeated project summary query parameter.',
      );
    values[key] = key === 'limit' ? Number(value) : value;
  }
  const parsed = productProjectSummaryQuerySchema.safeParse(values);
  if (!parsed.success)
    throw new TeamStoreError(
      400,
      'invalid_request',
      'Use a valid project continuation and page size.',
    );
  return parsed.data;
}
export function productResourceQuery(params: URLSearchParams | undefined) {
  const values: Record<string, unknown> = {};
  for (const [key, value] of params ?? new URLSearchParams()) {
    if (
      !['q', 'type', 'use', 'tag', 'project', 'status', 'limit', 'after'].includes(key) ||
      key in values
    )
      throw new TeamStoreError(
        400,
        'invalid_request',
        'Unknown or repeated resource query parameter.',
      );
    if (key === 'limit') {
      if (!/^[1-9][0-9]*$/.test(value))
        throw new TeamStoreError(
          400,
          'invalid_request',
          'Use a resource page size between 1 and 50.',
        );
      values[key] = Number(value);
    } else values[key] = value;
  }
  const parsed = productResourceQuerySchema.safeParse(values);
  if (!parsed.success)
    throw new TeamStoreError(
      400,
      'invalid_request',
      'Use valid resource filters and a page size between 1 and 50.',
    );
  return parsed.data;
}
function historyQuery(params: URLSearchParams | undefined) {
  const result: { limit?: number; beforeRevision?: number } = {};
  if (!params) return result;
  for (const [key, value] of params) {
    if (
      !['limit', 'beforeRevision'].includes(key) ||
      params.getAll(key).length !== 1 ||
      !/^[1-9][0-9]*$/.test(value)
    )
      throw new TeamStoreError(400, 'invalid_request', 'Invalid history page query.');
    const number = Number(value);
    if (!Number.isSafeInteger(number) || (key === 'limit' && number > 50))
      throw new TeamStoreError(
        400,
        'invalid_request',
        'History page limits must be between 1 and 50.',
      );
    if (key === 'limit') result.limit = number;
    else result.beforeRevision = number;
  }
  return result;
}
export async function handleProductCatalogRequest(
  request: ProductCatalogRequest,
): Promise<ProductCatalogReply | undefined> {
  const { root, method, pathname, body } = request;
  const access = request.access ?? { mode: 'local' as const };
  if (
    !/^\/api\/product\/(?:catalog|projects|resources|assignments|requests)(?:\/|$)/.test(pathname)
  )
    return undefined;
  try {
    if (
      !pathname.endsWith('/history') &&
      !pathname.endsWith('/skill-export') &&
      pathname !== '/api/product/resources' &&
      pathname !== '/api/product/projects' &&
      request.searchParams?.size
    )
      throw new TeamStoreError(
        400,
        'invalid_request',
        'This endpoint does not accept query parameters.',
      );
    const fields =
      body && typeof body === 'object'
        ? (body as { resource?: unknown; changes?: unknown })[
            method === 'PATCH' ? 'changes' : 'resource'
          ]
        : undefined;
    const hasAttachments =
      fields &&
      typeof fields === 'object' &&
      'skillFiles' in fields &&
      Array.isArray(fields.skillFiles) &&
      fields.skillFiles.length > 0;
    const bodyLimit =
      (hasAttachments && /^\/api\/product\/resources(?:\/[a-f0-9-]{36})?$/i.test(pathname)) ||
      /^\/api\/product\/resources\/[a-f0-9-]{36}\/contributions$/.test(pathname)
        ? 256 * 1024
        : 64 * 1024;
    if (
      ['POST', 'PATCH'].includes(method) &&
      Buffer.byteLength(JSON.stringify(body) ?? '', 'utf8') > bodyLimit
    )
      throw new TeamStoreError(
        413,
        'too_large',
        'The product request exceeds ' + bodyLimit / 1024 + ' KiB.',
      );
    if (pathname === '/api/product/catalog' && method === 'GET') {
      const catalog = await readProductCatalog(root, access);
      return response({
        ...catalog,
        resources: catalog.resources.map((resource) => ({
          ...resource,
          canEdit: request.allowWrites && resource.canEdit,
        })),
        capabilities: {
          canManage: request.allowWrites && catalog.capabilities.canManage,
          canCreateResources: request.allowWrites && catalog.capabilities.canCreateResources,
          canAddCreatedWork: request.allowWrites && catalog.capabilities.canAddCreatedWork,
        },
      });
    }
    if (pathname === '/api/product/projects' && method === 'GET')
      return response(
        await listProductProjectSummaries(
          root,
          productProjectSummaryQuery(request.searchParams),
          access,
        ),
      );
    if (pathname === '/api/product/projects' && request.searchParams?.size)
      throw new TeamStoreError(
        400,
        'invalid_request',
        'Project writes do not accept query parameters.',
      );
    if (pathname === '/api/product/resources' && method === 'GET') {
      const page = await listProductResources(
        root,
        productResourceQuery(request.searchParams),
        access,
      );
      return response({
        ...page,
        items: page.items.map((resource) => ({
          ...resource,
          canEdit: request.allowWrites && resource.canEdit,
        })),
      });
    }
    if (pathname === '/api/product/resources' && request.searchParams?.size)
      throw new TeamStoreError(
        400,
        'invalid_request',
        'Resource writes do not accept query parameters.',
      );
    if (pathname === '/api/product/projects' && method === 'POST') {
      denyWrite(request);
      return response(await createProductProject(root, body, access), 201);
    }
    if (
      method === 'POST' &&
      (pathname === '/api/product/resources/git-import/preview' ||
        pathname === '/api/product/resources/git-import/apply')
    ) {
      // Only the explicitly authorized local workspace owner can select a
      // local checkout. Team HTTP must never expose arbitrary local object reads.
      if (access.mode !== 'local')
        throw new TeamStoreError(
          403,
          'forbidden',
          'Git package import is a local workspace operation.',
        );
      denyWrite(request);
      return response(
        pathname.endsWith('/preview')
          ? await previewProductGitSkill(root, body)
          : await applyProductGitSkill(root, body),
      );
    }
    const contribution =
      /^\/api\/product\/resources\/([a-f0-9-]{36})\/contributions(?:\/([a-f0-9-]{36})(?:\/(decision))?)?$/.exec(
        pathname,
      );
    if (contribution) {
      const [, resourceId, proposalId, action] = contribution;
      if (access.mode !== 'team')
        throw new TeamStoreError(
          403,
          'forbidden',
          'Contributions require an authenticated team catalog.',
        );
      if (method === 'GET' && !action)
        return response(
          proposalId
            ? await readTeamResourceContribution(root, resourceId!, proposalId, access)
            : await listTeamResourceContributions(root, resourceId!, access),
        );
      if (method === 'POST' && !proposalId) {
        denyWrite(request);
        if (
          !body ||
          typeof body !== 'object' ||
          (body as { resourceId?: unknown }).resourceId !== resourceId
        )
          throw new TeamStoreError(
            400,
            'invalid_request',
            'Contribution resource must match the selected route.',
          );
        return response(await submitTeamResourceContribution(root, body, access));
      }
      if (method === 'POST' && proposalId && action === 'decision') {
        denyWrite(request);
        return response(
          await decideTeamResourceContribution(root, resourceId!, proposalId, body, access),
        );
      }
    }
    if (pathname === '/api/product/resources' && method === 'POST') {
      denyWrite(request);
      return response(await createProductResource(root, body, access), 201);
    }
    if (pathname === '/api/product/assignments' && method === 'POST') {
      denyWrite(request);
      return response(await assignProductWork(root, body, access));
    }
    const match =
      /^\/api\/product\/(projects|resources|requests)\/([a-fA-F0-9-]{36})(?:\/(history|work|skill-export))?$/.exec(
        pathname,
      );
    if (match?.[1] && match[2]) {
      const kind = match[1],
        entityId = match[2],
        detail = match[3];
      if (kind === 'requests' && !detail && method === 'GET')
        return response(await inspectProductRequest(root, entityId, access));
      if (kind === 'projects') {
        if (method === 'PATCH' && !detail) {
          denyWrite(request);
          return response(await updateProductProject(root, entityId, body, access));
        }
        if (method === 'GET' && detail === 'history')
          return response(
            await readProductProjectHistory(
              root,
              entityId,
              access,
              historyQuery(request.searchParams),
            ),
          );
        if (method === 'GET' && detail === 'work') {
          const project = await readProductProject(root, entityId, access);
          return response({
            projectId: project.id,
            revision: project.revision,
            workIds: project.workIds,
          });
        }
        if (method === 'GET' && !detail)
          return response({ project: await readProductProject(root, entityId, access) });
      }
      if (kind === 'resources') {
        if (method === 'GET' && detail === 'skill-export') {
          const params = request.searchParams ?? new URLSearchParams();
          if (
            params.size !== 2 ||
            params.getAll('revision').length !== 1 ||
            params.getAll('digest').length !== 1 ||
            !/^[1-9][0-9]*$/.test(params.get('revision') ?? '') ||
            !/^[a-f0-9]{64}$/.test(params.get('digest') ?? '')
          )
            throw new TeamStoreError(
              400,
              'invalid_request',
              'Select the exact resource revision and digest to export.',
            );
          const selected = await readProductResourceDetail(root, entityId, access);
          if (
            selected.resource.revision !== Number(params.get('revision')) ||
            selected.digest !== params.get('digest')
          )
            throw new TeamStoreError(
              409,
              'conflict',
              'The resource changed. Read the version to export again.',
            );
          if (selected.resource.status !== 'active')
            throw new TeamStoreError(
              409,
              'archived',
              'Archived resources remain readable but cannot be newly exported.',
            );
          const { bytes, ...exported } = exportProductResourceSkill(
            selected.resource,
            selected.digest,
          );
          return response({ ...exported, dataBase64: bytes.toString('base64') });
        }
        if (method === 'PATCH' && !detail) {
          denyWrite(request);
          return response(await updateProductResource(root, entityId, body, access));
        }
        if (method === 'GET' && detail === 'history')
          return response(
            await readProductResourceHistory(
              root,
              entityId,
              access,
              historyQuery(request.searchParams),
            ),
          );
        if (method === 'GET' && !detail) {
          const selected = await readProductResourceDetail(root, entityId, access);
          return response({
            ...selected,
            capabilities: {
              ...selected.capabilities,
              canEdit: request.allowWrites && selected.capabilities.canEdit,
            },
          });
        }
      }
    }
    return response(
      { error: { code: 'not_found', message: 'Unknown product catalog endpoint.' } },
      404,
    );
  } catch (error) {
    if (error instanceof ProductResourceSkillError)
      return response({ error: { code: error.code, message: error.message } }, error.status);
    if (error instanceof TeamStoreError)
      return response({ error: { code: error.code, message: error.message } }, error.status);
    return response(
      {
        error: {
          code: 'catalog_unavailable',
          message:
            'The catalog could not complete this request. Keep your draft and inspect the saved result before trying again.',
        },
      },
      500,
    );
  }
}
