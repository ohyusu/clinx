import { z } from 'zod';
import {
  inspectRemoteTeamEvent,
  inspectRemoteTeamCandidate,
  inspectRemoteTeamRequirement,
  inspectTeamAction,
  listRemoteTeamMembers,
  listRemoteTeamWork,
  listRemoteLinkedTeamWork,
  listTeamConnections,
  previewTeamAction,
  previewTeamConnection,
  readTeamConnection,
  saveTeamConnection,
  submitTeamAction,
} from './team-client.js';
import {
  listTeamLinks,
  previewTeamLink,
  readTeamLink,
  saveTeamLink,
  resumeTeamLink,
} from './team-links.js';
import {
  inspectTeamCandidatePublication,
  listTeamCandidatePublications,
  previewTeamCandidatePublication,
  publishTeamCandidate,
} from './team-candidates.js';
import {
  adoptTeamFeedback,
  inspectTeamFeedbackAdoption,
  listTeamFeedbackAdoptions,
  previewTeamFeedbackAdoption,
  resumeTeamFeedbackAdoption,
} from './team-feedback.js';
import { listCandidates } from './experience-candidates.js';
import { listTasks, taskSummary } from './task.js';
import { workspaceConfiguration } from './workspace.js';
import {
  teamCandidatePublicationInputSchema,
  teamConnectionInputSchema,
  teamFeedbackAdoptionInputSchema,
  teamLinkInputSchema,
  teamScopeAdoptionInputSchema,
  teamRemoteActionInputSchema,
  teamWorkQuerySchema,
} from './schema.js';
import type { ReviewOptions } from './review-owner.js';
import { errorResult } from './output.js';
import { productTeamPublicationRoute } from './product-team-publication-routes.js';
import { TeamResponseError } from './team-share.js';
import { TeamWorkQueryError } from './team-work-query.js';
import {
  abandonTeamScopeAdoption,
  inspectTeamScopeAdoption,
  listTeamScopeAdoptions,
  previewTeamScopeAdoption,
  saveTeamScopeAdoption,
  TeamScopeNotRecordedError,
} from './team-scope-adoption.js';

const uuid = teamConnectionInputSchema.shape.id;
const saveEnvelope = z.strictObject({
  input: z.unknown(),
  expectedPreviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
type Reply = { status: number; body: unknown };
type Request = {
  root: string;
  taskId?: string;
  pathname: string;
  method: string;
  options: Readonly<ReviewOptions>;
  readBody: () => Promise<unknown>;
};

/** This adapter runs only after the review server's authentication, Origin,
 * capability and admission checks. It owns no host, runner or execution. */
export async function reviewTeamRequest(request: Request): Promise<Reply | undefined> {
  if (!/^\/api\/team(?:\/|\?|$)/.test(request.pathname)) return undefined;
  const { root, taskId, options, method } = request;
  const url = new URL(request.pathname, 'http://localhost');
  const path = url.pathname;
  const capabilities = {
    allowTeamWrites: options.allowTeamWrites ?? false,
    allowTaskWrites: options.allowTaskWrites ?? false,
    allowFeedback: options.allowFeedback ?? false,
  };
  let dispatched = false;
  const invoke = async (action: () => Promise<unknown>) => {
    // Once a bridge call is entered, a thrown error cannot prove no durable
    // intent or effect exists. The UI must retain its exact request identity.
    dispatched = true;
    return action();
  };
  const ok = (body: unknown): Reply => ({ status: 200, body });
  const query = (allowed: string[]) => {
    for (const key of url.searchParams.keys()) {
      if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
        throw new Error('Unknown or repeated team query parameter');
    }
  };
  const connectionId = () => uuid.parse(url.searchParams.get('connectionId'));
  const selectedTask = () => {
    if (taskId === undefined) throw new Error('Select a local task for this operation');
    return taskId;
  };
  const scopedLink = async (value: unknown, requireSaved = false) => {
    const link = await readTeamLink(root, uuid.parse(value));
    if (taskId !== undefined && link.taskId !== taskId)
      throw new Error('Team association belongs to a different local task');
    if (requireSaved && link.state !== 'saved')
      throw new Error('Complete the original local association before making another team change');
    return link;
  };
  const actionScope = async (requireSaved = false) => {
    const value = url.searchParams.get('linkId');
    if (taskId !== undefined && value === null)
      throw new Error('A task-scoped team action requires its exact local association');
    if (value === null) return undefined;
    const link = await scopedLink(value, requireSaved);
    return { connectionId: link.connectionId, requirementId: link.requirementId };
  };
  try {
    if (method !== 'GET' && method !== 'POST')
      return { status: 405, body: { error: 'Use GET or POST', notRecorded: true } };
    if (method === 'POST' && !capabilities.allowTeamWrites)
      return {
        status: 403,
        body: { error: 'Team collaboration writes are disabled', notRecorded: true },
      };
    if (
      method === 'POST' &&
      /^\/api\/team\/(?:links(?:\/preview|\/[^/]+\/resume)?|scope(?:\/preview|\/[^/]+\/abandon)?)$/.test(
        path,
      ) &&
      !capabilities.allowTaskWrites
    )
      return {
        status: 403,
        body: { error: 'Team association requires task writes', notRecorded: true },
      };
    if (
      method === 'POST' &&
      /^\/api\/team\/feedback(?:\/preview|\/[^/]+\/resume)?$/.test(path) &&
      !capabilities.allowFeedback
    )
      return {
        status: 403,
        body: { error: 'Team feedback adoption requires feedback writes', notRecorded: true },
      };

    if (path === '/api/team/publications' || path.startsWith('/api/team/publications/')) {
      query([]);
      return (
        (await productTeamPublicationRoute({
          root,
          taskId: selectedTask(),
          pathname: path,
          method,
          readBody: request.readBody,
        })) ?? undefined
      );
    }

    if (path === '/api/team/connections' && method === 'GET') {
      query([]);
      return ok({ ...(await listTeamConnections(root)), capabilities });
    }
    const connectionMatch = /^\/api\/team\/connections\/([^/]+)$/.exec(path);
    if (connectionMatch && method === 'GET') {
      query([]);
      return ok(await readTeamConnection(root, uuid.parse(connectionMatch[1])));
    }
    if (
      (path === '/api/team/connections/preview' || path === '/api/team/connections') &&
      method === 'POST'
    ) {
      query([]);
      const preview = path.endsWith('/preview');
      const raw = await request.readBody();
      const envelope = preview ? null : saveEnvelope.parse(raw);
      const input = teamConnectionInputSchema.parse(envelope ? envelope.input : raw);
      return ok(
        await invoke(() =>
          preview
            ? previewTeamConnection(root, input)
            : saveTeamConnection(root, input, envelope!.expectedPreviewDigest),
        ),
      );
    }
    if (path === '/api/team/work' && method === 'GET') {
      query(['connectionId', 'cursor', 'limit', 'q', 'view', 'project']);
      const connection = connectionId();
      const limit = url.searchParams.get('limit');
      if (limit !== null && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit))
        throw new Error('Team work page limit must be between 1 and 50');
      const selection = {
        limit: limit === null ? 50 : Number(limit),
        ...(url.searchParams.has('cursor') ? { cursor: url.searchParams.get('cursor') } : {}),
        ...(url.searchParams.has('q') ? { q: url.searchParams.get('q') } : {}),
        ...(url.searchParams.has('view') ? { view: url.searchParams.get('view') } : {}),
        ...(url.searchParams.has('project') ? { project: url.searchParams.get('project') } : {}),
      };
      if (selection.view === 'linked') {
        const { view: _view, ...localSelection } = selection;
        const options = teamWorkQuerySchema
          .pick({ q: true, cursor: true, limit: true, project: true })
          .parse(localSelection);
        const links = await listTeamLinks(root, taskId);
        if (links.truncated || links.issues.length)
          throw new TeamWorkQueryError(
            503,
            'Some local associations could not be read. Repair them before querying linked work.',
          );
        return ok({
          ...(await listRemoteLinkedTeamWork(
            root,
            connection,
            links.records.filter(
              (record) => record.connectionId === connection && record.state === 'saved',
            ),
            options,
          )),
          capabilities,
        });
      }
      return ok({
        ...(await listRemoteTeamWork(root, connection, teamWorkQuerySchema.parse(selection))),
        capabilities,
      });
    }
    if (path === '/api/team/members' && method === 'GET') {
      query(['connectionId']);
      return ok(await listRemoteTeamMembers(root, connectionId()));
    }
    const requirementMatch = /^\/api\/team\/requirements\/([^/]+)$/.exec(path);
    if (requirementMatch && method === 'GET') {
      query(['connectionId', 'cursor']);
      const requirementId = teamLinkInputSchema.shape.requirementId.parse(requirementMatch[1]);
      const cursor = url.searchParams.get('cursor');
      if (cursor !== null && (cursor.length === 0 || cursor.length > 4096))
        throw new Error('Invalid team event cursor');
      return ok({
        ...(await inspectRemoteTeamRequirement(root, connectionId(), requirementId, {
          limit: 50,
          ...(cursor === null ? {} : { cursor }),
        })),
        capabilities,
      });
    }
    if (path === '/api/team/selected-candidate' && method === 'GET') {
      query(['connectionId', 'requirementId', 'candidateId', 'digest', 'linkId']);
      const scope = await actionScope();
      const connection = connectionId();
      const requirement = z.string().min(1).parse(url.searchParams.get('requirementId'));
      if (scope && (scope.connectionId !== connection || scope.requirementId !== requirement))
        throw new Error('The selected candidate does not belong to this task association.');
      return ok(
        await inspectRemoteTeamCandidate(
          root,
          connection,
          requirement,
          z.string().min(1).parse(url.searchParams.get('candidateId')),
          url.searchParams.get('digest') ?? undefined,
        ),
      );
    }
    if (path === '/api/team/scope' && method === 'GET') {
      query(['linkId']);
      return ok(
        await listTeamScopeAdoptions(
          root,
          selectedTask(),
          url.searchParams.get('linkId') ?? undefined,
        ),
      );
    }
    const abandonScopeMatch = /^\/api\/team\/scope\/([^/]+)\/abandon$/.exec(path);
    if (abandonScopeMatch && method === 'POST') {
      query([]);
      const id = selectedTask();
      const input = z
        .strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(await request.readBody());
      return ok(
        await invoke(() =>
          abandonTeamScopeAdoption(
            root,
            id,
            uuid.parse(abandonScopeMatch[1]),
            input.expectedDigest,
          ),
        ),
      );
    }
    const scopeMatch = /^\/api\/team\/scope\/([^/]+)$/.exec(path);
    if (scopeMatch && method === 'GET') {
      query([]);
      return ok(await inspectTeamScopeAdoption(root, selectedTask(), uuid.parse(scopeMatch[1])));
    }
    if ((path === '/api/team/scope/preview' || path === '/api/team/scope') && method === 'POST') {
      query([]);
      const id = selectedTask();
      const raw = await request.readBody();
      if (path.endsWith('/preview')) {
        const input = z.strictObject({ linkId: uuid }).parse(raw);
        await scopedLink(input.linkId, true);
        return ok(await previewTeamScopeAdoption(root, id, input));
      }
      const envelope = saveEnvelope.parse(raw);
      const input = teamScopeAdoptionInputSchema.parse(envelope.input);
      await scopedLink(input.linkId, true);
      return ok(
        await invoke(() => saveTeamScopeAdoption(root, id, input, envelope.expectedPreviewDigest)),
      );
    }
    if (path === '/api/team/links' && method === 'GET') {
      query([]);
      const links = await listTeamLinks(root, taskId);
      if (taskId !== undefined) {
        const task = await taskSummary(root, taskId);
        return ok({ ...links, capabilities, taskId, taskTitle: task.title });
      }
      const [tasks, workspace] = await Promise.all([
        listTasks(root, { limit: 200 }),
        workspaceConfiguration(root),
      ]);
      return ok({
        ...links,
        capabilities,
        taskId: null,
        workspace: {
          tasks: tasks.tasks.map((task) => ({ id: task.id, title: task.title })),
          sources:
            workspace.config?.sources.map((source) => ({ id: source.id, path: source.path })) ?? [],
          nextAfter: tasks.nextAfter,
          issues: tasks.issues ?? [],
          setupRequired: workspace.config === null,
        },
      });
    }
    const linkResume = /^\/api\/team\/links\/([^/]+)\/resume$/.exec(path);
    if (linkResume && method === 'POST') {
      query([]);
      const link = await scopedLink(linkResume[1]);
      const input = z
        .strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(await request.readBody());
      if (link.digest !== input.expectedDigest)
        throw new Error('The original local association digest differs');
      return ok(await invoke(() => resumeTeamLink(root, link.id, input.expectedDigest, taskId)));
    }
    const linkMatch = /^\/api\/team\/links\/([^/]+)$/.exec(path);
    if (linkMatch && method === 'GET') {
      query([]);
      return ok(await scopedLink(linkMatch[1]));
    }
    if ((path === '/api/team/links/preview' || path === '/api/team/links') && method === 'POST') {
      query([]);
      const preview = path.endsWith('/preview');
      const raw = await request.readBody();
      const envelope = preview ? null : saveEnvelope.parse(raw);
      const input = teamLinkInputSchema.parse(envelope ? envelope.input : raw);
      if (taskId !== undefined && (input.taskId !== taskId || input.mode !== 'existing'))
        throw new Error('This task entry can only associate its existing local task');
      return ok(
        await invoke(() =>
          preview
            ? previewTeamLink(root, input)
            : saveTeamLink(root, input, envelope!.expectedPreviewDigest),
        ),
      );
    }
    if (path === '/api/team/candidates' && method === 'GET') {
      query([]);
      const id = selectedTask();
      const [candidates, publications] = await Promise.all([
        listCandidates(root, id),
        listTeamCandidatePublications(root, id),
      ]);
      return ok({ candidates, publications, capabilities });
    }
    const publicationMatch = /^\/api\/team\/candidates\/([^/]+)$/.exec(path);
    if (publicationMatch && method === 'GET') {
      query([]);
      const id = selectedTask();
      return ok(await inspectTeamCandidatePublication(root, uuid.parse(publicationMatch[1]), id));
    }
    if (
      (path === '/api/team/candidates/preview' || path === '/api/team/candidates') &&
      method === 'POST'
    ) {
      query([]);
      selectedTask();
      const preview = path.endsWith('/preview');
      const raw = await request.readBody();
      const envelope = preview ? null : saveEnvelope.parse(raw);
      const input = teamCandidatePublicationInputSchema.parse(envelope ? envelope.input : raw);
      await scopedLink(input.linkId, true);
      return ok(
        await invoke(() =>
          preview
            ? previewTeamCandidatePublication(root, input)
            : publishTeamCandidate(root, input, envelope!.expectedPreviewDigest),
        ),
      );
    }
    if (path === '/api/team/updates' && method === 'GET') {
      query(['linkId', 'cursor']);
      selectedTask();
      const link = await scopedLink(url.searchParams.get('linkId'));
      const cursor = url.searchParams.get('cursor');
      if (cursor !== null && (cursor.length === 0 || cursor.length > 4096))
        throw new Error('Invalid team event cursor');
      return ok({
        ...(await inspectRemoteTeamRequirement(root, link.connectionId, link.requirementId, {
          limit: 50,
          ...(cursor === null ? {} : { cursor }),
        })),
        link,
        capabilities,
      });
    }
    const eventMatch = /^\/api\/team\/events\/([^/]+)$/.exec(path);
    if (eventMatch && method === 'GET') {
      query(['linkId']);
      selectedTask();
      const link = await scopedLink(url.searchParams.get('linkId'));
      return ok(
        await inspectRemoteTeamEvent(
          root,
          link.connectionId,
          link.requirementId,
          uuid.parse(eventMatch[1]),
        ),
      );
    }
    if (path === '/api/team/feedback' && method === 'GET') {
      query([]);
      return ok({ ...(await listTeamFeedbackAdoptions(root, selectedTask())), capabilities });
    }
    const feedbackResume = /^\/api\/team\/feedback\/([^/]+)\/resume$/.exec(path);
    if (feedbackResume && method === 'POST') {
      query([]);
      const id = selectedTask();
      const input = z
        .strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/) })
        .parse(await request.readBody());
      return ok(
        await invoke(() =>
          resumeTeamFeedbackAdoption(root, uuid.parse(feedbackResume[1]), input.expectedDigest, id),
        ),
      );
    }
    const feedbackMatch = /^\/api\/team\/feedback\/([^/]+)$/.exec(path);
    if (feedbackMatch && method === 'GET') {
      query([]);
      const id = selectedTask();
      return ok(await inspectTeamFeedbackAdoption(root, uuid.parse(feedbackMatch[1]), id));
    }
    if (
      (path === '/api/team/feedback/preview' || path === '/api/team/feedback') &&
      method === 'POST'
    ) {
      query([]);
      selectedTask();
      const preview = path.endsWith('/preview');
      const raw = await request.readBody();
      const envelope = preview ? null : saveEnvelope.parse(raw);
      const input = teamFeedbackAdoptionInputSchema.parse(envelope ? envelope.input : raw);
      await scopedLink(input.linkId, true);
      return ok(
        await invoke(() =>
          preview
            ? previewTeamFeedbackAdoption(root, input)
            : adoptTeamFeedback(root, input, envelope!.expectedPreviewDigest),
        ),
      );
    }
    const actionMatch = /^\/api\/team\/actions\/([^/]+)$/.exec(path);
    if (actionMatch && method === 'GET') {
      query(['linkId']);
      const scope = await actionScope();
      return ok(await inspectTeamAction(root, uuid.parse(actionMatch[1]), scope));
    }
    if (
      (path === '/api/team/actions/preview' || path === '/api/team/actions') &&
      method === 'POST'
    ) {
      query(['linkId']);
      const scope = await actionScope(true);
      const preview = path.endsWith('/preview');
      const raw = await request.readBody();
      const envelope = preview ? null : saveEnvelope.parse(raw);
      const input = teamRemoteActionInputSchema.parse(envelope ? envelope.input : raw);
      if (
        scope &&
        (input.connectionId !== scope.connectionId || input.requirementId !== scope.requirementId)
      )
        throw new Error('Team action does not match this task association');
      return ok(
        await invoke(() =>
          preview
            ? previewTeamAction(root, input)
            : submitTeamAction(root, input, envelope!.expectedPreviewDigest),
        ),
      );
    }
    return {
      status: 404,
      body: { error: 'Team route not found', ...(method === 'POST' ? { notRecorded: true } : {}) },
    };
  } catch (error) {
    const status =
      method === 'GET' &&
      path === '/api/team/work' &&
      (error instanceof TeamWorkQueryError || error instanceof TeamResponseError)
        ? error.status !== null && error.status >= 400 && error.status <= 599
          ? error.status
          : 502
        : 400;
    return {
      status,
      body: {
        ...errorResult(error, 'review'),
        ...(method === 'POST' && (!dispatched || error instanceof TeamScopeNotRecordedError)
          ? { notRecorded: true }
          : {}),
      },
    };
  }
}
