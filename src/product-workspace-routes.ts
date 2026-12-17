import { z } from 'zod';
import {
  createProductWork,
  previewProductContinuation,
  ProductWorkspaceError,
  readProductArtifact,
  readProductCandidate,
  readProductFeedbackContinuation,
  readProductWork,
  readProductWorkBasis,
  readProductWorkList,
  readProductWorkOverview,
  previewToken,
  type ProductWorkspaceServices,
} from './product-workspace.js';
import { timingSafeEqual } from 'node:crypto';
import { addResultFeedback, resultFeedbackNotRecorded } from './result-feedback.js';
import { readFeedback } from './feedback-store.js';
import { experienceCandidateReferenceSchema } from './schema.js';
import {
  previewWorkItems,
  reviewWorkItemProgress,
  reviewWorkItems,
  saveWorkItemProgress,
  saveWorkItems,
} from './work-items.js';
import {
  readWorkItemProposal,
  workItemProposalCandidates,
  previewWorkItemProposal,
  saveWorkItemProposal,
  InvalidNativeWorkItemProposalError,
  WorkItemProposalNotRecordedError,
} from './work-item-proposals.js';
import { readWorkItemAdoption } from './work-item-adoptions.js';
import { reviewPlan } from './review-plan.js';
import { reviewScenarios } from './review-scenarios.js';
import { reviewResults } from './review-results.js';

export interface ProductWorkspaceRequest {
  root: string;
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  body?: unknown;
}
export interface ProductWorkspaceResponse {
  status: number;
  body: unknown;
  binary?: Buffer;
  headers?: Record<string, string>;
}

// Only this exact route can authenticate a framed document without a session header.
export const productPreviewPath =
  /^\/api\/product\/work\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}\/candidates\/([a-f0-9-]{36})\/artifacts\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})\/preview$/;

const feedbackSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/),
  reportedAt: z.string().datetime(),
  candidate: z.strictObject({
    id: z
      .string()
      .uuid()
      .regex(/^[a-f0-9-]{36}$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    observation: experienceCandidateReferenceSchema.optional(),
    component: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/)
      .optional(),
  }),
  title: z.string().trim().min(1).max(120).optional(),
  actual: z.string().trim().min(1).max(8192),
  expected: z.string().trim().min(1).max(8192).optional(),
  locale: z.enum(['en', 'zh-CN']).default('zh-CN'),
});

function query(params: URLSearchParams, allowed: string[]) {
  const result: Record<string, string> = {};
  for (const [key, value] of params) {
    if (!allowed.includes(key) || key in result)
      throw new ProductWorkspaceError('Unknown or repeated query parameter');
    result[key] = value;
  }
  return result;
}

async function saveProductFeedback(root: string, task: string, value: unknown) {
  const input = feedbackSchema.parse(value);
  let component = input.candidate.component;
  if (!component) {
    // Keep the original component on an identical retry even if result originals
    // have subsequently changed. The existing feedback writer validates identity.
    try {
      const prior = await readFeedback(root, task, input.id);
      const origin = prior.report.resultContext?.origin;
      if (
        origin?.kind === 'candidate' &&
        origin.id === input.candidate.id &&
        origin.digest === input.candidate.digest
      )
        component = origin.component;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (!component) {
      const candidate = await readProductCandidate(
        root,
        task,
        input.candidate.id,
        input.candidate.digest,
      );
      if (candidate.components.length !== 1)
        throw new ProductWorkspaceError('Select the affected result component', 409);
      component = candidate.components[0]!.id;
    }
  }
  const actual = input.title ? input.title + '\n\n' + input.actual : input.actual;
  if (actual.length > 8192)
    throw new ProductWorkspaceError('Feedback is longer than 8192 characters');
  const submission = {
    id: input.id,
    reportedAt: input.reportedAt,
    locale: input.locale,
    actual,
    ...(input.expected ? { expected: input.expected } : {}),
    origin: {
      kind: 'candidate' as const,
      id: input.candidate.id,
      digest: input.candidate.digest,
      component,
      ...(input.candidate.observation ? { observation: input.candidate.observation } : {}),
    },
  };

  try {
    const feedback = await addResultFeedback(root, task, submission);
    return { status: 200, body: { feedback, submission, executed: false } };
  } catch (error) {
    const notRecorded = await resultFeedbackNotRecorded(root, task, submission);
    return {
      status: 409,
      body: {
        error:
          error instanceof Error ? error.message.slice(0, 2048) : 'Feedback outcome is unknown',
        ...(notRecorded ? { notRecorded: true } : {}),
        submission,
        inspectUrl:
          '/tasks/' + encodeURIComponent(task) + '/api/feedback/' + encodeURIComponent(input.id),
      },
    };
  }
}

/** Call only after the review server's token, Host, same-origin and owner-lease
 * checks. This adapter also enforces each write capability; no generic feedback
 * permission may authorize task creation or native work. */
export async function productWorkspaceRoute(
  request: ProductWorkspaceRequest,
  services: ProductWorkspaceServices,
): Promise<ProductWorkspaceResponse | null> {
  const { root, method, pathname, searchParams, body } = request;
  if (!/^\/api\/product\/work(?:\/|$)/.test(pathname)) return null;
  try {
    if (pathname === '/api/product/work') {
      if (method === 'GET') {
        const values = query(searchParams, ['q', 'state', 'project', 'after', 'limit', 'view']);
        if (values.view !== undefined) {
          if (values.view !== 'home' || Object.keys(values).length !== 1)
            throw new ProductWorkspaceError('The home overview does not accept list filters');
          return { status: 200, body: await readProductWorkOverview(root, services) };
        }
        return {
          status: 200,
          body: await readProductWorkList(root, {
            ...values,
            ...(values.limit ? { limit: Number(values.limit) } : {}),
          }),
        };
      }
      if (method === 'POST') {
        query(searchParams, []);
        if (!services.options.allowTaskWrites)
          return { status: 403, body: { error: 'Task creation is disabled', notRecorded: true } };
        return { status: 201, body: await createProductWork(root, body) };
      }
      return {
        status: 405,
        body: { error: 'Method not allowed' },
        headers: { Allow: 'GET, POST' },
      };
    }
    if (pathname === '/api/product/work/new') {
      query(searchParams, []);
      return method === 'GET'
        ? { status: 200, body: await readProductWorkBasis(root, services.options) }
        : { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
    }
    const match = /^\/api\/product\/work\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})(?:\/(.*))?$/.exec(
      pathname,
    );
    if (!match) return { status: 404, body: { error: 'Product work route was not found' } };
    const task = match[1]!;
    const suffix = match[2] ?? '';
    if (!suffix) {
      query(searchParams, []);
      return method === 'GET'
        ? { status: 200, body: await readProductWork(root, task, services) }
        : { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
    }
    const feedbackContinuation = /^feedback\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})\/continuation$/.exec(
      suffix,
    );
    if (feedbackContinuation) {
      if (method !== 'GET')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
      const values = query(searchParams, ['sequence', 'digest']);
      return {
        status: 200,
        body: await readProductFeedbackContinuation(root, task, {
          id: feedbackContinuation[1],
          sequence: Number(values.sequence),
          digest: values.digest,
        }),
      };
    }
    if (suffix === 'continue/preview') {
      query(searchParams, []);
      if (method !== 'POST')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'POST' } };
      if (!services.owner?.hostConnection.enabled)
        return { status: 200, body: await previewProductContinuation(root, task, body, services) };
      if (
        !services.options.allowHostTurns &&
        !services.options.allowHostSetup &&
        !services.options.allowLocalHostStart &&
        !services.options.withCodex
      )
        return { status: 403, body: { error: 'Native work is disabled' } };
      return { status: 200, body: await previewProductContinuation(root, task, body, services) };
    }
    if (suffix === 'feedback') {
      query(searchParams, []);
      if (method !== 'POST')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'POST' } };
      if (!services.options.allowFeedback)
        return { status: 403, body: { error: 'Result feedback is disabled' } };
      return await saveProductFeedback(root, task, body);
    }
    // Work items are the unit a real multi-surface requirement is delivered in.
    // Keeping them reachable only from the review server made the product's plan
    // panel read-only, so a requirement covering eleven product surfaces had no
    // place to say which of them was done.
    if (suffix === 'work-items') {
      query(searchParams, []);
      if (method === 'GET')
        return {
          status: 200,
          body: {
            ...(await reviewWorkItems(root, task)),
            allowTaskWrites: !!services.options.allowTaskWrites,
          },
        };
      return {
        status: 405,
        body: { error: 'Method not allowed' },
        headers: { Allow: 'GET' },
      };
    }
    // The plan and its scenarios are read by the same product panel that shows
    // work items; leaving them on the review origin made the panel half-load.
    if (suffix === 'plan' && method === 'GET') {
      query(searchParams, []);
      return {
        status: 200,
        body: {
          ...(await reviewPlan(root, task)),
          allowTaskWrites: !!services.options.allowTaskWrites,
        },
      };
    }
    if (suffix === 'scenarios' && method === 'GET') {
      query(searchParams, []);
      return {
        status: 200,
        body: {
          ...(await reviewScenarios(root, task)),
          allowTaskWrites: !!services.options.allowTaskWrites,
        },
      };
    }
    // The plan panel shows each condition's disposition next to the acceptance
    // table. Without results that column silently stayed at "not assessed", so
    // a decided condition still looked undecided.
    if (suffix === 'results' && method === 'GET') {
      const selection = Object.fromEntries(searchParams);
      const executions = services.owner?.executions;
      const hostTurns = services.owner?.hostConnection.turns;
      return {
        status: 200,
        body: {
          ...(await reviewResults(root, task, selection, {
            ...(executions ? { executions } : {}),
            ...(hostTurns ? { hostTurns } : {}),
          })),
          capabilities: {
            allowFeedback: !!services.options.allowFeedback,
            allowTaskWrites: !!services.options.allowTaskWrites,
            allowAttachments: !!services.options.allowAttachments,
            allowChecks: !!services.options.allowChecks,
            allowHostTurns: !!services.owner?.hostConnection.enabled,
          },
        },
      };
    }
    if (suffix === 'work-items/proposals') {
      query(searchParams, []);
      if (method !== 'GET')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
      return {
        status: 200,
        body: {
          ...(await workItemProposalCandidates(root, task)),
          allowTaskWrites: !!services.options.allowTaskWrites,
        },
      };
    }
    if (suffix === 'work-items/proposals/read') {
      query(searchParams, []);
      if (method !== 'POST')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'POST' } };
      return { status: 200, body: await readWorkItemProposal(root, task, body) };
    }
    if (suffix === 'work-items/adoption') {
      query(searchParams, ['revision']);
      if (method !== 'GET')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
      const revision = searchParams.get('revision');
      return {
        status: 200,
        body: await readWorkItemAdoption(root, task, revision ? { revision } : undefined),
      };
    }
    if (suffix === 'work-items/proposals/preview' || suffix === 'work-items/proposals/save') {
      query(searchParams, []);
      if (method !== 'POST')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'POST' } };
      if (!services.options.allowTaskWrites)
        return { status: 403, body: { error: 'Task writes are disabled', notRecorded: true } };
      return {
        status: 200,
        body: suffix.endsWith('/preview')
          ? await previewWorkItemProposal(root, task, body)
          : await saveWorkItemProposal(root, task, body),
      };
    }
    if (suffix === 'work-items/preview') {
      query(searchParams, []);
      if (method !== 'POST')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'POST' } };
      if (!services.options.allowTaskWrites)
        return { status: 403, body: { error: 'Task writes are disabled', notRecorded: true } };
      return { status: 200, body: await previewWorkItems(root, task, body) };
    }
    if (suffix === 'work-items/save') {
      query(searchParams, []);
      if (method !== 'POST')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'POST' } };
      if (!services.options.allowTaskWrites)
        return { status: 403, body: { error: 'Task writes are disabled', notRecorded: true } };
      return { status: 200, body: await saveWorkItems(root, task, body) };
    }
    const workItemProgress = /^work-items\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})\/progress$/.exec(
      suffix,
    );
    if (workItemProgress) {
      query(searchParams, []);
      if (method === 'GET')
        return {
          status: 200,
          body: await reviewWorkItemProgress(root, task, workItemProgress[1]!),
        };
      if (method === 'POST') {
        if (!services.options.allowTaskWrites)
          return { status: 403, body: { error: 'Task writes are disabled', notRecorded: true } };
        return {
          status: 200,
          body: await saveWorkItemProgress(root, task, workItemProgress[1]!, body),
        };
      }
      return {
        status: 405,
        body: { error: 'Method not allowed' },
        headers: { Allow: 'GET, POST' },
      };
    }
    const candidate = productPreviewPath.exec(pathname);
    if (candidate) {
      if (method !== 'GET')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
      const values = query(searchParams, ['digest', 'token']);
      const secret = services.previewSecret;
      const supplied = values.token ?? '';
      const expected =
        secret && supplied
          ? previewToken(secret, {
              task,
              candidate: candidate[1]!,
              digest: values.digest ?? '',
              artifact: candidate[2]!,
            })
          : null;
      if (!expected || supplied.length !== expected.length)
        return { status: 404, body: { error: 'Not found' } };
      let matches = false;
      try {
        matches = timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
      } catch {
        matches = false;
      }
      if (!matches) return { status: 404, body: { error: 'Not found' } };
      const artifact = await readProductArtifact(
        root,
        task,
        candidate[1]!,
        candidate[2]!,
        values.digest ?? '',
        secret,
      );
      // Keep the opaque origin even if the preview is opened outside its iframe.
      return {
        status: 200,
        body: null,
        binary: artifact.bytes,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy':
            "sandbox allow-scripts allow-forms allow-modals; default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data: blob:; script-src 'unsafe-inline' 'unsafe-eval' blob:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
          // This document is meant to be framed by the product page on the
          // same origin; the outer server default denies framing entirely.
          'X-Frame-Options': 'SAMEORIGIN',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        },
      };
    }
    const artifactRoute =
      /^candidates\/([a-f0-9-]{36})(?:\/artifacts\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95}))?$/.exec(
        suffix,
      );
    if (artifactRoute) {
      if (method !== 'GET')
        return { status: 405, body: { error: 'Method not allowed' }, headers: { Allow: 'GET' } };
      const values = query(
        searchParams,
        artifactRoute[2] ? ['digest', 'download'] : ['digest', 'observation', 'observationDigest'],
      );
      if (values.download !== undefined && values.download !== '1')
        throw new ProductWorkspaceError('Download must be 1');
      if (!artifactRoute[2]) {
        if (
          Boolean(values.observation) !== Boolean(values.observationDigest) ||
          ('observation' in values && !values.observation) ||
          ('observationDigest' in values && !values.observationDigest)
        )
          throw new ProductWorkspaceError('Select the exact observation ID and digest together');
        const observation = values.observation
          ? experienceCandidateReferenceSchema.parse({
              id: values.observation,
              digest: values.observationDigest,
            })
          : undefined;
        return {
          status: 200,
          body: await readProductCandidate(
            root,
            task,
            artifactRoute[1]!,
            values.digest ?? '',
            observation,
          ),
        };
      }
      const artifact = await readProductArtifact(
        root,
        task,
        artifactRoute[1]!,
        artifactRoute[2],
        values.digest ?? '',
        services.previewSecret,
      );
      if (values.download === '1')
        return {
          status: 200,
          body: null,
          binary: artifact.bytes,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition':
              'attachment; filename="' +
              artifact.content.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 160) +
              '"',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'X-Content-Type-Options': 'nosniff',
          },
        };
      return { status: 200, body: artifact.content };
    }
    return { status: 404, body: { error: 'Product work route was not found' } };
  } catch (error) {
    if (error instanceof InvalidNativeWorkItemProposalError)
      return {
        status: 422,
        body: {
          error: error.message,
          code: 'invalid_native_work_item_proposal',
          issues: error.issues,
        },
      };
    if (error instanceof WorkItemProposalNotRecordedError)
      return {
        status: 409,
        body: { error: error.message, code: 'work_item_proposal_not_recorded', notRecorded: true },
      };
    if (error instanceof ProductWorkspaceError)
      return {
        status: error.status,
        body: { error: error.message, ...(error.notRecorded ? { notRecorded: true } : {}) },
      };
    if (error instanceof z.ZodError)
      return {
        status: 400,
        body: {
          error: 'Invalid product request',
          issues: error.issues.map((entry) => ({
            path: entry.path.join('.'),
            message: entry.message,
          })),
        },
      };
    throw error;
  }
}
