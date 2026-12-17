import { z } from 'zod';
import {
  readNativeSkillReadObservation,
  removeNativeSkillReadObservation,
} from './native-skill-observation.js';
import {
  previewTeamResourceContribution,
  applyTeamResourceContribution,
  inspectTeamResourceContribution,
  listTeamResourceContributionSubmissions,
} from './team-resource-contribution.js';
import {
  readResourceReview,
  listResourceReviews,
  resourceReviewEvidence,
  previewResourceReview,
  applyResourceReview,
  previewResourceImprovement,
} from './resource-learning.js';
import { applyProductResourceImprovement } from './product-catalog.js';
import {
  resolveResourceCollection,
  previewResourceCollectionUse,
  applyResourceCollectionUse,
  readResourceCollectionDecision,
  listResourceCollectionHistory,
} from './product-resource-collections.js';
import { listResourceSkills, manageResourceSkill } from './install.js';
import { observeResourceSkillDiscovery } from './host-skill-discovery.js';
import type { SocketIdentity } from './codex-socket.js';
import type { ReviewOptions } from './review-owner.js';
import { captureGithubIssue } from './github-business-source.js';
import {
  decideProductMaterial,
  listProductMaterials,
  materialId,
  materialTaskId,
  previewMaterialAdoption,
  ProductMaterialError,
  readMaterialDecision,
  readProductMaterial,
} from './product-materials.js';
import {
  applyResourceWorkspace,
  captureProductResource,
  previewResourceWorkspace,
  readMaterialResourceCatalog,
  readMaterialResourceProjects,
  readMaterialResourceDetail,
  exportMaterialSkill,
  exportResourceSkill,
  projectCatalogSkill,
  readResourceWorkspaceDecision,
  resourceWorkspaceDefinition,
} from './product-resource-adapters.js';
import { workspaceConfiguration } from './workspace.js';
import { productMaterialPreviewInputSchema } from './schema.js';
import { productResourceQuery, productProjectSummaryQuery } from './product-catalog-routes.js';

export async function productMaterialRoute(
  request: {
    root: string;
    method: string;
    pathname: string;
    searchParams: URLSearchParams;
    body?: unknown;
  },
  options: ReviewOptions,
  nativeEndpoint?: () => SocketIdentity | undefined,
): Promise<{ status: number; body: unknown } | null> {
  const { root, method, pathname, searchParams, body } = request;
  const prefix = '/api/product/materials';
  if (pathname !== prefix && !pathname.startsWith(prefix + '/')) return null;
  const response = (value: unknown, status = 200) => ({ status, body: value });
  const queries = (allowed: string[]) => {
    const values: Record<string, string> = {};
    for (const [key, value] of searchParams) {
      if (!allowed.includes(key) || key in values)
        throw new ProductMaterialError('Unknown or repeated query parameter.');
      values[key] = value;
    }
    return values;
  };
  const write = () => {
    if (!options.allowTaskWrites)
      throw new ProductMaterialError(
        'This local session does not allow work-material reads or decisions. Open a writable work session.',
        403,
      );
  };
  const canContribute = options.allowTaskWrites === true && options.allowTeamWrites === true;
  const workspaceWrite = async () => {
    const configured = (await workspaceConfiguration(root)).config !== null;
    if (
      !options.allowWorkspaceSetup ||
      !options.allowCheckWrites ||
      (configured && (!options.allowSourceRegistration || !options.allowSourceRelocation))
    )
      throw new ProductMaterialError(
        'Whole-configuration replacement requires the existing workspace, check, source registration, and relocation permissions.',
        403,
      );
  };
  try {
    if (method === 'POST' && Buffer.byteLength(JSON.stringify(body) ?? '') > 128 * 1024)
      throw new ProductMaterialError('Material request exceeds 128 KiB.', 413);
    if (method === 'POST' && pathname === prefix + '/collections/resolve') {
      queries([]);
      return response(await resolveResourceCollection(root, body));
    }
    if (
      method === 'POST' &&
      (pathname === prefix + '/collections/preview' || pathname === prefix + '/collections/apply')
    ) {
      queries([]);
      write();
      return response(
        pathname.endsWith('/preview')
          ? await previewResourceCollectionUse(root, body)
          : await applyResourceCollectionUse(root, body),
      );
    }
    const collectionDecision =
      /^\/api\/product\/materials\/collections\/decisions\/([a-f0-9-]{36})$/.exec(pathname);
    if (collectionDecision && method === 'GET') {
      queries([]);
      return response(await readResourceCollectionDecision(root, collectionDecision[1]!));
    }
    if (method === 'GET' && pathname === prefix + '/resource-reviews') {
      const query = queries(['task', 'snapshot']);
      return response(
        await listResourceReviews(root, materialTaskId.parse(query.task), query.snapshot),
      );
    }
    if (method === 'GET' && pathname === prefix + '/resource-reviews/evidence') {
      const query = queries(['task']);
      return response(await resourceReviewEvidence(root, materialTaskId.parse(query.task)));
    }
    const reviewRoute = /^\/api\/product\/materials\/resource-reviews\/([a-f0-9-]{36})$/.exec(
      pathname,
    );
    if (method === 'GET' && reviewRoute) {
      const query = queries(['task']);
      return response(
        await readResourceReview(root, materialTaskId.parse(query.task), reviewRoute[1]!),
      );
    }
    if (
      method === 'POST' &&
      (pathname === prefix + '/resource-reviews/preview' ||
        pathname === prefix + '/resource-reviews/apply')
    ) {
      queries([]);
      write();
      return response(
        pathname.endsWith('/preview')
          ? await previewResourceReview(root, body)
          : await applyResourceReview(root, body),
      );
    }
    if (
      method === 'POST' &&
      (pathname === prefix + '/resource-improvement/preview' ||
        pathname === prefix + '/resource-improvement/apply')
    ) {
      queries([]);
      write();
      if (!options.allowWorkspaceSetup)
        throw new ProductMaterialError('Local resource editing authority is required.', 403);
      return response(
        pathname.endsWith('/preview')
          ? await previewResourceImprovement(root, body)
          : await applyProductResourceImprovement(root, body),
      );
    }
    if (
      method === 'POST' &&
      (pathname === prefix + '/team-contributions/preview' ||
        pathname === prefix + '/team-contributions/apply')
    ) {
      queries([]);
      if (!canContribute)
        throw new ProductMaterialError('Team contributions require task and team writes.', 403);
      return response(
        pathname.endsWith('/preview')
          ? await previewTeamResourceContribution(root, body)
          : await applyTeamResourceContribution(root, body),
      );
    }
    if (method === 'GET' && pathname === prefix + '/team-contributions') {
      const query = queries(['task', 'review', 'digest']);
      return response(
        await listTeamResourceContributionSubmissions(
          root,
          materialTaskId.parse(query.task),
          materialId.parse(query.review),
          z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .parse(query.digest),
        ),
      );
    }
    const contribution = /^\/api\/product\/materials\/team-contributions\/([a-f0-9-]{36})$/.exec(
      pathname,
    );
    if (method === 'GET' && contribution) {
      queries([]);
      return response(await inspectTeamResourceContribution(root, contribution[1]!));
    }
    const nativeObservation =
      /^\/api\/product\/materials\/native-observations\/([a-f0-9-]{36})(?:\/(remove))?$/.exec(
        pathname,
      );
    if (nativeObservation) {
      const query = queries(['task']),
        task = materialTaskId.parse(query.task);
      if (method === 'GET' && !nativeObservation[2])
        return response(await readNativeSkillReadObservation(root, task, nativeObservation[1]!));
      if (method === 'POST' && nativeObservation[2] === 'remove') {
        write();
        return response(
          await removeNativeSkillReadObservation(root, task, nativeObservation[1]!, body),
        );
      }
    }
    if (pathname === prefix + '/capabilities' && method === 'GET') {
      queries([]);
      return response({
        canCapture: options.allowTaskWrites === true,
        canAdopt: options.allowTaskWrites === true,
        canContribute,
        canImproveResource:
          options.allowTaskWrites === true && options.allowWorkspaceSetup === true,
      });
    }
    if (pathname === prefix && method === 'GET') {
      const query = queries(['task', 'before']);
      const taskId = materialTaskId.parse(query.task);
      if (query.before) materialId.parse(query.before);
      return response({
        ...(await listProductMaterials(root, taskId, query.before)),
        collections: await listResourceCollectionHistory(root, taskId),
        capabilities: {
          canRead: options.allowTaskWrites === true,
          canAdopt: options.allowTaskWrites === true,
        },
      });
    }
    if (pathname === prefix + '/resource-catalog' && method === 'GET') {
      const query = queries([
        'connection',
        'q',
        'type',
        'use',
        'tag',
        'project',
        'status',
        'limit',
        'after',
      ]);
      const params = new URLSearchParams(searchParams);
      params.delete('connection');
      return response(
        await readMaterialResourceCatalog(
          root,
          query.connection ? materialId.parse(query.connection) : null,
          productResourceQuery(params),
        ),
      );
    }
    if (pathname === prefix + '/resource-projects' && method === 'GET') {
      const query = queries(['connection', 'limit', 'after']);
      const params = new URLSearchParams(searchParams);
      params.delete('connection');
      return response(
        await readMaterialResourceProjects(
          root,
          query.connection ? materialId.parse(query.connection) : null,
          productProjectSummaryQuery(params),
        ),
      );
    }
    const resourceExport =
      /^\/api\/product\/materials\/resource-catalog\/([a-f0-9-]{36})\/skill-export$/.exec(pathname);
    if (resourceExport && method === 'GET') {
      const query = queries(['connection', 'revision', 'digest']);
      const revision = Number(query.revision);
      if (
        !/^[1-9][0-9]*$/.test(query.revision ?? '') ||
        !Number.isSafeInteger(revision) ||
        !/^[a-f0-9]{64}$/.test(query.digest ?? '')
      )
        throw new ProductMaterialError(
          'Select the exact Skill revision and digest before exporting.',
        );
      return response(
        await exportResourceSkill(
          root,
          query.connection ? materialId.parse(query.connection) : null,
          resourceExport[1]!,
          revision,
          query.digest!,
        ),
      );
    }
    const resourceDetail = /^\/api\/product\/materials\/resource-catalog\/([a-f0-9-]{36})$/.exec(
      pathname,
    );
    if (resourceDetail && method === 'GET') {
      const query = queries(['connection']);
      return response(
        await readMaterialResourceDetail(
          root,
          query.connection ? materialId.parse(query.connection) : null,
          resourceDetail[1]!,
        ),
      );
    }
    queries([]);
    if (pathname === prefix + '/skill-projection/capabilities' && method === 'GET')
      return response({ canProject: options.allowWorkspaceSetup === true });
    if (pathname === prefix + '/skill-projection/discover' && method === 'POST') {
      const endpoint = nativeEndpoint?.();
      if (!endpoint)
        throw new ProductMaterialError(
          'Connect an authorized native host before checking Skill discovery.',
          403,
        );
      const input = z.strictObject({ name: z.string().min(1).max(64) }).parse(body);
      const observed = await observeResourceSkillDiscovery(root, input.name, endpoint);
      const current = nativeEndpoint?.();
      if (
        !current ||
        current.path !== endpoint.path ||
        current.dev !== endpoint.dev ||
        current.ino !== endpoint.ino
      )
        throw new ProductMaterialError('The selected host connection changed. Check again.', 409);
      return response(observed);
    }
    if (pathname === prefix + '/skill-projection/managed' && method === 'GET')
      return response({
        ...(await listResourceSkills(root)),
        canManage: options.allowWorkspaceSetup === true,
        canObserveHost: Boolean(nativeEndpoint?.()),
      });
    if (
      method === 'POST' &&
      (pathname === prefix + '/skill-projection/manage-preview' ||
        pathname === prefix + '/skill-projection/manage-apply')
    ) {
      if (!options.allowWorkspaceSetup)
        throw new ProductMaterialError(
          'This local session cannot change workspace Skill files.',
          403,
        );
      return response(await manageResourceSkill(root, body, pathname.endsWith('/manage-apply')));
    }

    if (
      method === 'POST' &&
      (pathname === prefix + '/skill-projection/preview' ||
        pathname === prefix + '/skill-projection/apply')
    ) {
      if (!options.allowWorkspaceSetup)
        throw new ProductMaterialError(
          'This local session cannot change workspace Skill files.',
          403,
        );
      return response(await projectCatalogSkill(root, body, pathname.endsWith('/apply')));
    }
    if (method === 'POST' && pathname === prefix + '/github/reads') {
      write();
      return response(await captureGithubIssue(root, body));
    }
    if (method === 'POST' && pathname === prefix + '/resources/reads') {
      write();
      return response(await captureProductResource(root, body));
    }
    const receipt = /^\/api\/product\/materials\/decisions\/([a-f0-9-]{36})$/.exec(pathname);
    if (receipt && method === 'GET') return response(await readMaterialDecision(root, receipt[1]!));
    const application = /^\/api\/product\/materials\/workspace-decisions\/([a-f0-9-]{36})$/.exec(
      pathname,
    );
    if (application && method === 'GET')
      return response(await readResourceWorkspaceDecision(root, application[1]!));
    const match =
      /^\/api\/product\/materials\/([a-f0-9-]{36})(?:\/(preview|decisions|workspace-preview|workspace-apply|skill-export))?$/.exec(
        pathname,
      );
    if (match) {
      const id = materialId.parse(match[1]);
      const action = match[2];
      if (!action && method === 'GET') {
        const snapshot = await readProductMaterial(root, id);
        let definition: unknown = null;
        if (snapshot.origin.kind === 'resource') {
          try {
            definition = resourceWorkspaceDefinition(snapshot);
          } catch {
            /* Plain materials remain readable. */
          }
        }
        return response({ ...snapshot, definition });
      }
      if (method === 'GET' && action === 'skill-export')
        return response(await exportMaterialSkill(root, id));
      if (method === 'POST' && action === 'preview') {
        write();
        const input = productMaterialPreviewInputSchema.parse(body);
        return response(
          await previewMaterialAdoption(root, input.taskId, id, {
            useAs: input.useAs,
            decision: input.decision,
          }),
        );
      }
      if (method === 'POST' && action === 'decisions') {
        write();
        const input = z.record(z.string(), z.unknown()).parse(body);
        if ('snapshotId' in input)
          throw new ProductMaterialError('The snapshot is selected by the route.');
        return response(await decideProductMaterial(root, { ...input, snapshotId: id }));
      }
      if (method === 'POST' && action === 'workspace-preview') {
        await workspaceWrite();
        return response(await previewResourceWorkspace(root, id, body));
      }
      if (method === 'POST' && action === 'workspace-apply') {
        await workspaceWrite();
        return response(await applyResourceWorkspace(root, id, body));
      }
    }
    return response({ error: 'Unknown material endpoint.' }, 404);
  } catch (error) {
    const status =
      error instanceof ProductMaterialError
        ? error.status
        : error instanceof z.ZodError
          ? 400
          : typeof (error as { status?: unknown })?.status === 'number'
            ? (error as { status: number }).status
            : (error as NodeJS.ErrnoException).code === 'ENOENT'
              ? 404
              : 409;
    const message =
      error instanceof z.ZodError
        ? 'The material request or saved source record is invalid.'
        : error instanceof Error
          ? error.message.slice(0, 2048)
          : 'This material operation could not be completed.';
    return response({ error: message, preserved: true }, status);
  }
}
