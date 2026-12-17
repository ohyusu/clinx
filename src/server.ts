import { share } from './share.js';
import { exactJson } from './exact-json.js';
import { FlowConnection } from './delivery/flow.js';
import { SiteConnection } from './delivery/site.js';
import type { SiteOptions } from './delivery/site-options.js';
import { recoveryView, activeDeliveries } from './delivery/recovery.js';
import { LocalDelivery, type LocalDeliveryOptions } from './delivery/workbench.js';
import { libraryRequest } from './library-view.js';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { z } from 'zod';
import { bytesHash, ensure, Fault } from './identity.js';
import { checkRevision, reviseFromBrief } from './context/requirements.js';
import { Command, Id, Brief, artifactMaxBytes, ScopeLimit, RequestedResult } from './schema.js';
import { ListFilter, Workspace } from './task.js';
import { evaluate } from './evaluation/service.js';
import { LocalDatabase, type Database } from './storage/database.js';
import { LocalNotes } from './local-notes.js';
import { selectProject, reopenProject, type ProjectSelection } from './projects.js';
import { assess } from './inspect.js';
import { errorDetails } from './output.js';
import { handoff, inspectionNote, repairHandoff } from './handoff.js';
import { sessionNote } from './session.js';
import { draftGoal } from './status.js';

export interface ServeOptions {
  db: Database;
  project: string;
  team: boolean;
  port?: number;
  roots?: string[];
  personal?: { state: string; selection?: ProjectSelection; work?: string };
  publicOrigin?: string;
  artifacts?: boolean;
  library?: string;
  delivery?: LocalDeliveryOptions;
  site?: SiteOptions;
}
const staticAssets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/review-sheet.js', ['review-sheet.js', 'text/javascript']],
  ['/share-dialog.js', ['share-dialog.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/flow.js', ['flow.js', 'text/javascript']],
  ['/site.js', ['site.js', 'text/javascript']],
  ['/site-steps.js', ['site-steps.js', 'text/javascript']],
  ['/experience.js', ['experience.js', 'text/javascript']],
  ['/reproduce.js', ['reproduce.js', 'text/javascript']],
  ['/first-plan.js', ['first-plan.js', 'text/javascript']],
  ['/start.js', ['start.js', 'text/javascript']],
  ['/continuity.js', ['continuity.js', 'text/javascript']],
  ['/return.js', ['return.js', 'text/javascript']],
  ['/consumer.js', ['consumer.js', 'text/javascript']],
  ['/artifacts.js', ['artifacts.js', 'text/javascript']],
  ['/trial-ui.js', ['rehearsal.js', 'text/javascript']],
  ['/label.js', ['../dist/context/label.js', 'text/javascript']],
  ['/patch-check.js', ['../dist/patch-check.js', 'text/javascript']],
  ['/patch-text.js', ['../dist/patch-text.js', 'text/javascript']],
  ['/patch-review.js', ['patch-review.js', 'text/javascript']],
  ['/answer.js', ['../dist/answer.js', 'text/javascript']],
  ['/scope.js', ['../dist/context/scope.js', 'text/javascript']],
  ['/decision.js', ['../dist/context/decision.js', 'text/javascript']],
  ['/rehearsal.js', ['../dist/context/rehearsal.js', 'text/javascript']],
  ['/brief.js', ['brief.js', 'text/javascript']],
  ['/document.js', ['../dist/context/document.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
]);
async function payload(
  req: IncomingMessage,
  limit = 2 * 1024 * 1024,
  strict = false,
): Promise<unknown> {
  ensure(
    req.headers['content-type']?.split(';')[0] === 'application/json',
    'CONTENT_TYPE',
    'Expected application/json',
    415,
  );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    ensure(size <= limit, 'SIZE', 'Request body too large', 413);
    chunks.push(bytes);
  }
  const text = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks));
  return strict ? exactJson(text) : (JSON.parse(text) as unknown);
}
function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}
export async function serve(options: ServeOptions) {
  const { db, team, project } = options;
  const artifacts = !!options.artifacts;
  ensure(!artifacts || team, 'SCOPE', 'File sharing requires a team service');
  Id.parse(project);
  const port = z
    .int()
    .min(0)
    .max(65535)
    .parse(options.port ?? 0);
  ensure(
    !options.delivery || (!team && !options.publicOrigin),
    'LOCAL_ONLY',
    'Delivery profiles are only available in a private local workspace',
  );
  const personal = options.personal;
  ensure(
    !personal || (!team && !options.publicOrigin && db instanceof LocalDatabase),
    'LOCAL_ONLY',
    'Personal notes require the local workspace',
  );
  if (personal && db instanceof LocalDatabase) db.assertLocation(personal.state);
  const selection = personal
    ? (personal.selection ?? (await selectProject(personal.state, project, options.roots ?? [])))
    : undefined;
  ensure(
    !selection || selection.project === project,
    'PROJECT_MISMATCH',
    'Check the selected personal project',
  );
  const roots = selection?.roots ?? options.roots ?? [];
  await selection?.check();
  if (personal?.work) {
    const api = new Workspace(db, project, { mode: 'personal' });
    await api.current(Id.parse(personal.work));
  }
  const notes =
    personal && selection
      ? new LocalNotes(personal.state, project, selection.scope, selection.guard)
      : undefined;
  ensure(
    !options.site ||
      (!options.delivery && personal && selection && roots.length && db instanceof LocalDatabase),
    'LOCAL_ONLY',
    'Use explicit personal projects and choose either a profile or local site connection.',
  );
  const connection =
    options.site && personal && selection
      ? options.site.apiPath !== undefined
        ? new FlowConnection(options.site, personal.state, selection, db)
        : new SiteConnection(options.site, personal.state, selection, db)
      : undefined;
  let delivery = options.delivery
    ? new LocalDelivery(options.delivery, roots, db, selection?.checkBinding)
    : undefined;
  const token = team ? '' : randomBytes(32).toString('base64url');
  if (options.publicOrigin) {
    const publicUrl = new URL(options.publicOrigin);
    ensure(
      team && publicUrl.protocol === 'https:' && publicUrl.origin === options.publicOrigin,
      'ORIGIN',
      'Only a canonical HTTPS team origin is allowed',
    );
  }
  let origin = '';
  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    ensure(
      origin &&
        req.headers.host === new URL(origin).host &&
        (!req.headers.origin || req.headers.origin === origin),
      'ORIGIN',
      'Origin mismatch',
      403,
    );
    const url = new URL(req.url ?? '/', origin);
    ensure(url.origin === origin, 'ORIGIN', 'Origin mismatch', 403);
    const path = url.pathname;
    if (req.method === 'GET' && path === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const asset = staticAssets.get(path);
    if (asset && req.method === 'GET') {
      const bytes = await readFile(new URL('../web/' + asset[0], import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1] + '; charset=utf-8' });
      res.end(bytes);
      return;
    }
    ensure(
      !req.headers['x-clinx-project'] || req.headers['x-clinx-project'] === project,
      'UNAVAILABLE',
      'Team project mismatch',
      403,
    );
    const match = req.headers.authorization?.match(/^Bearer ([\w.-]{40,256})$/);
    const bearer = match?.[1];
    ensure(
      bearer && (team || bytesHash(bearer) === bytesHash(token)),
      'AUTH',
      'Enter an active credential for this workspace',
      401,
    );
    delivery?.checkState();
    const api = new Workspace(
      db,
      project,
      team ? { mode: 'team', token: bearer } : { mode: 'personal' },
    );
    const send = (data: unknown) => reply(res, 200, data);
    const noteView = async (state: ReturnType<LocalNotes['read']>) => {
      const work = state.pin.work
        ? await api.current(state.pin.work).catch((e: unknown) => {
            if (e instanceof Fault && e.code === 'NOT_FOUND') return null;
            throw e;
          })
        : null;
      return { ...state, pinned: work && !work.archived ? work : null };
    };
    if (req.method === 'GET') {
      if (path === '/api/me')
        return send({
          ...(await api.me()),
          team,
          ...(team ? { artifacts } : !options.publicOrigin ? { canPrepareShare: true } : {}),
          library: !team && Boolean(options.library),
          ...(delivery
            ? { delivery: delivery.description }
            : connection
              ? { site: connection.settings }
              : {}),
          roots: team ? 0 : roots.length,
          attention: true,
          ...(personal ? { recovery: true } : {}),
          ...(selection?.version && selection.view.bound
            ? { reopen: reopenProject(project, selection.version) }
            : {}),
          ...(selection ? { localContext: selection.view } : {}),
        });
      if (path === '/api/attention')
        return send(await api.attention({ after: url.searchParams.get('after') ?? '' }));
      if (notes && path === '/api/notes') {
        await api.me();
        await selection!.check();
        const current = await noteView(notes.read());
        await selection!.check();
        return send(current);
      }
      if (personal && (path === '/api/recovery' || path === '/api/recovery/active')) {
        const keys = [...url.searchParams.keys()];
        const active = path.endsWith('/active');
        ensure(
          new Set(keys).size === keys.length &&
            keys.every((key) => !active && (key === 'work' || key === 'request')),
          'INPUT',
          'Specify the work and optional request once',
        );
        if (active) return send(await activeDeliveries(api, personal.state));
        return send(
          await recoveryView(
            api,
            personal.state,
            roots,
            Id.parse(url.searchParams.get('work')),
            url.searchParams.has('request') ? Id.parse(url.searchParams.get('request')) : undefined,
          ),
        );
      }
      if (delivery && path === '/api/delivery/status')
        return send(await delivery.status(api, url.searchParams));
      if (path === '/api/works') {
        const filter = ListFilter.parse(url.searchParams.get('filter') ?? 'all');
        return send(await api.list({ filter, after: url.searchParams.get('after') ?? '' }));
      }
      const w = /^\/api\/works\/([\w.-]+)\/(result|history)$/.exec(path);
      if (w)
        return send(
          w[2] === 'history'
            ? await api.history(w[1]!, Number(url.searchParams.get('after') ?? 0))
            : await api.result(w[1]!),
        );
      const inspection = /^\/api\/works\/([\w.-]+)\/inspection\/([\w.-]+)\/([\w.-]+)$/.exec(path);
      if (inspection)
        return send(
          inspectionNote(await api.result(inspection[1]!), inspection[2]!, inspection[3]!),
        );
      const repair = /^\/api\/works\/([\w.-]+)\/handoff\/repair\/([\w.-]+)$/.exec(path);
      if (repair) return send(repairHandoff(await api.result(repair[1]!), repair[2]!));
      const note = /^\/api\/works\/([\w.-]+)\/handoff\/(builder|reviewer)$/.exec(path);
      if (note)
        return send(
          handoff(await api.result(note[1]!), note[2] === 'builder' ? 'builder' : 'reviewer'),
        );
      const file = /^\/api\/works\/([\w.-]+)\/artifacts\/([1-9]\d*)$/.exec(path);
      if (file && artifacts) return send(await api.artifact(file[1]!, Number(file[2])));
      const feedback = /^\/api\/works\/([\w.-]+)\/feedback\/([\w.-]+)$/.exec(path);
      if (feedback) return send(await api.feedback(feedback[1]!, feedback[2]!));
      const edition = /^\/api\/works\/([\w.-]+)\/edition\/(\d+)$/.exec(path);
      if (edition) return send(await api.edition(edition[1]!, Number(edition[2])));
      const op = /^\/api\/operations\/([\w.-]+)$/.exec(path);
      if (op) return send(await api.receipt(op[1]!));
    }
    if (req.method === 'POST') {
      const user = await api.me();
      if (artifacts && path === '/api/artifacts/attach') {
        ensure(
          user.roles.includes('contributor'),
          'FORBIDDEN',
          'Only a contributor can share a file',
          403,
        );
        const { command, content } = z
          .strictObject({ command: Command, content: z.string() })
          .parse(await payload(req, 4 * Math.ceil(artifactMaxBytes / 3) + 128 * 1024));
        return send(await api.attach(command, content));
      }
      const raw = await payload(req, undefined, path.startsWith('/api/flow/'));
      // Receipt reads and stopping an existing delivery must remain possible if a
      // checkout moves. A replaced root cannot receive fresh work or local notes.
      if (selection && path !== '/api/delivery/stop') await selection.check();
      // A local preview has no credential, approval parameter or remote write path.
      if (!team && !options.publicOrigin && path === '/api/share/preview') {
        const { plan, seq, candidate } = z
          .strictObject({
            plan: z.unknown(),
            seq: z.int().positive(),
            candidate: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .parse(raw);
        const preview = await share(api, plan);
        ensure(
          'source' in preview &&
            preview.source?.sequence === seq &&
            preview.source.candidate === candidate,
          'STALE',
          '本机交付已变化，请重新打开工作。',
          409,
        );
        return send(preview);
      }
      if (notes && path === '/api/notes/draft') {
        const { expected, text } = z
          .strictObject({ expected: z.string(), text: z.string().nullable() })
          .parse(raw);
        return send(await noteView(notes.draft(expected, text)));
      }
      if (notes && path === '/api/notes/pin') {
        const { expected, work, seq } = z
          .strictObject({
            expected: z.string(),
            work: Id.nullable(),
            seq: z.int().positive().nullable(),
          })
          .parse(raw);
        if (work) {
          const current = await api.current(work);
          ensure(
            !current.archived && current.seq === seq,
            'STALE',
            'Review the current work before pinning it',
            409,
          );
          await selection!.check();
        }
        return send(await noteView(notes.pin(expected, work, seq)));
      }
      if (connection instanceof FlowConnection) {
        if (path === '/api/flow/observe') return send(await connection.observe(api, raw));
        if (path === '/api/flow/try') return send(await connection.trySteps(api, raw));
        if (path === '/api/flow/outcome') return send(await connection.outcome(api, raw));
      } else if (connection) {
        if (path === '/api/site/observe') return send(await connection.observe(api, raw));
        if (path === '/api/site/step') return send(await connection.step(api, raw));
      }
      if (
        connection &&
        path === (connection instanceof FlowConnection ? '/api/flow/connect' : '/api/site/connect')
      ) {
        delivery = await connection.connect(api, raw);
        return send({
          connected: true,
          ticket: (raw as { ticket: string }).ticket,
          delivery: delivery.description,
          saved: !!connection.settings.save,
        });
      }
      if (delivery && path.startsWith('/api/delivery/'))
        return send(await delivery.post(api, path.slice('/api/delivery/'.length), raw));
      const library = /^\/api\/library\/(list|search|preview|lock|current|scope)$/.exec(path);
      if (library) return send(await libraryRequest(api, options.library, library[1]!, raw));
      const study =
        /^\/api\/evaluate\/(prepare|suggest|propose|review|posttest|withdraw|freeze|record|registration|report|samples|improvement|recommend)$/.exec(
          path,
        );
      const context = { db, project, access: { mode: 'team' as const, token: bearer } };
      if (team && study) return send(await evaluate(context, study[1]!, raw));
      if (path === '/api/assess') {
        const { goal, brief, revising, goalSource, limit, result } = z
          .strictObject({
            goal: z.string().trim().min(1).max(4000),
            brief: Brief.optional(),
            goalSource: z.literal('selection').optional(),
            limit: ScopeLimit.optional(),
            result: RequestedResult.optional(),
            revising: z.strictObject({ work: Id, expected: z.int().positive() }).optional(),
          })
          .parse(raw);
        const revision = revising ? (await api.result(revising.work)).work : undefined;
        if (revision) {
          ensure(
            (!limit || limit === revision.goal.limit) &&
              (!result || result === revision.goal.result),
            'INPUT',
            'When selecting new excerpts keep the current limit. Change scope separately.',
          );
        }
        const assessment = await assess({
          goal,
          brief,
          goalSource,
          limit: revision?.goal.limit ?? limit,
          result: revision?.goal.result ?? result,
          roots: team ? [] : roots,
        });
        if (selection) {
          await selection.check();
          ensure(
            assessment.sources.length === selection.view.roots.length &&
              assessment.sources.every((r, i) => r.id === selection.view.roots[i]?.id),
            'SOURCE_CHANGED',
            'The selected engineering scope changed while reading',
            409,
          );
        }
        if (revising) {
          ensure(brief, 'INPUT', 'Select the new excerpts before revising');
          const work = revision!;
          ensure(work.seq === revising.expected, 'STALE', '工作已有更新，请重新核对引用。', 409);
          checkRevision(work, user);
          const change = reviseFromBrief(work, brief);
          const draft = change.draft;
          // Do not carry old write scope into a read-only investigation.
          // Keep the old selection visible for explicit removal or review.
          if (goal !== work.goal.detail) {
            if (assessment.intent.finish === 'diagnosis') draft.finish = 'diagnosis';
            else if (assessment.intent.scope.outcome === 'patch' && draft.finish !== 'diagnosis')
              draft.finish = 'change';
            // Existing boundaries are authoritative, even if identical to
            // an excerpt in the new request. Never filter or truncate them.
            draft.restrictions = [
              ...new Set([...draft.restrictions, ...assessment.intent.restrictions]),
            ].slice(0, 40);
            draft.detail = goal;
          }
          return send({ assessment, ...change, draft });
        }
        const draft = draftGoal(assessment, user, !team);
        if (!team)
          return send({
            assessment,
            draft,
            ...(!brief
              ? { session: sessionNote(assessment, selection?.view.bound ? project : undefined) }
              : {}),
          });
        if (user.accessLimit || !user.roles.includes('contributor'))
          return send({ assessment, draft });
        try {
          const regressions = await evaluate(context, 'suggest', assessment.goal);
          return send({ assessment, draft, regressions });
        } catch (e) {
          if (e instanceof Fault && (e.status === 401 || e.status === 403)) throw e;
          return send({
            assessment,
            draft,
            regressions: { items: [], truncated: true, unavailable: true },
          });
        }
      }
      if (path === '/api/commands') return send(await api.apply(Command.parse(raw)));
      if (path === '/api/manual') return send(await api.observe(raw, 'manual'));
    }
    throw new Fault('NOT_FOUND', 'No such operation', 404);
  }
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, (req, res) => {
    void handle(req, res).catch((e) => {
      const err = errorDetails(e, true);
      if (!res.headersSent) reply(res, err.status, err);
      else res.destroy();
    });
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  ensure(addr && typeof addr === 'object', 'PORT', 'Server did not bind');
  origin = options.publicOrigin ?? 'http://127.0.0.1:' + addr.port;
  return {
    url:
      origin +
      '/' +
      (team ? '' : '#key=' + token + (personal?.work ? '&work=' + personal.work : '')),
    port: addr.port,
    origin,
    close: async () => {
      const closed = once(server, 'close');
      connection?.close();
      server.close();
      server.closeIdleConnections();
      await Promise.all([closed, delivery?.close()]);
      notes?.close();
    },
  };
}
