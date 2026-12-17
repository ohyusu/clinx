import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import {
  selectedTeamPostgres,
  withPinnedTeamStorage,
  withTeamPostgresRead,
} from './team-postgres.js';
import { sha256 } from './files.js';
import { handleProductTeamArtifactRequest } from './product-team-artifact-routes.js';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import {
  addTeamCandidate,
  administerTeamMember,
  addTeamDecision,
  addTeamFeedback,
  addTeamFeedbackHandling,
  changeTeamResponsibility,
  getTeamMemberDirectory,
  getTeamEvent,
  getTeamCandidate,
  getTeamResponsibility,
  getTeamFeedbackHandling,
  listTeamWork,
  getTeamWork,
  type TeamWorkProjectScope,
  createTeamRequirement,
  getTeamIdentity,
  getTeamWorkspace,
  getTeamWorkspaceRequest,
  updateTeamWorkspace,
  getTeamCatalogIdentity,
  getTeamRequestReceipt,
  getTeamRequirement,
  listTeamEvents,
  listTeamMembers,
  listTeamRequirements,
  reviseTeamRequirement,
  TeamStoreError,
} from './team-store.js';
import { handleProductCatalogRequest } from './product-catalog-routes.js';
import { productHtml, productPolicy, serveProductAsset } from './product-ui.js';
import {
  teamEventKindSchema,
  teamWorkQuerySchema,
  type TeamEventKind,
  type TeamWorkQuery,
} from './schema.js';
import { readProductCatalog, readProductProject } from './product-catalog.js';

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_ACTIVE = 16;
const EMPTY_POLICY = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const DEFAULT_PAGE =
  '<!doctype html><html lang="en"><meta charset="utf-8"><title>clinx team</title>' +
  '<h1>clinx team</h1><p>This optional service stores shared requirements and member decisions.</p>' +
  '<p>Use an independently issued member credential with the team client. Execution stays on its original host.</p></html>';

function invalid(message: string): never {
  throw new TeamStoreError(400, 'invalid_request', message);
}
function publicOrigin(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.length > 2048 || value !== value.trim() || /[\s\\\u0000-\u001f\u007f]/.test(value))
    invalid('publicOrigin must be an HTTPS origin without a path, query or user information.');
  try {
    const parsed = new URL(value);
    if (
      !/^https:\/\/[^/?#@]+\/?$/i.test(value) ||
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    )
      invalid('publicOrigin must be an HTTPS origin without a path, query or user information.');
    return parsed.origin;
  } catch {
    return invalid(
      'publicOrigin must be an HTTPS origin without a path, query or user information.',
    );
  }
}
function commonHeaders(response: ServerResponse): void {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Pragma', 'no-cache');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', EMPTY_POLICY);
}
function json(response: ServerResponse, status: number, value: unknown): void {
  if (response.destroyed || response.writableEnded) return;
  const body = JSON.stringify(value);
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Content-Length', Buffer.byteLength(body));
  if (status === 413 || status === 503) response.setHeader('Connection', 'close');
  response.end(body);
}
function credential(
  request: IncomingMessage,
  sessions?: Map<string, BrowserSession>,
  cookieName?: string,
): string {
  if (request.headers.authorization !== undefined) {
    const match = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.authorization);
    if (match?.[1]) return match[1];
  } else if (cookieName && sessions) {
    const cookies = (request.headers.cookie ?? '')
      .split(';')
      .map((value) => value.trim())
      .filter((value) => value.startsWith(cookieName + '='));
    if (cookies.length === 1) {
      const value = cookies[0]!.slice(cookieName.length + 1);
      const session = /^[a-f0-9]{64}$/.test(value) ? sessions.get(sha256(value)) : undefined;
      if (session && session.expiresAt > Date.now()) {
        if (!['GET', 'HEAD'].includes(request.method ?? '') && request.headers.origin === undefined)
          throw new TeamStoreError(
            403,
            'forbidden',
            'Browser session writes require a same-origin request.',
          );
        return session.credential;
      }
    }
  }
  throw new TeamStoreError(401, 'unauthorized', 'A current member credential is required.');
}
function checkHeaders(
  request: IncomingMessage,
  configuredOrigin: string | undefined,
  port: number,
  allowNavigation = false,
): void {
  for (const name of [
    'host',
    'origin',
    'authorization',
    'cookie',
    'content-length',
    'content-type',
    'x-clinx-file-name',
    'x-clinx-media-type',
  ]) {
    let count = 0;
    for (let index = 0; index < request.rawHeaders.length; index += 2)
      if (request.rawHeaders[index]?.toLowerCase() === name) count++;
    if (count > 1) invalid('Duplicate security-relevant request headers are not supported.');
  }
  const host = request.headers.host;
  const allowed = configuredOrigin
    ? [new URL(configuredOrigin).host]
    : ['127.0.0.1:' + port, 'localhost:' + port];
  if (!host || !allowed.includes(host))
    throw new TeamStoreError(
      403,
      'forbidden',
      'The request Host is not configured for this service.',
    );
  const expectedOrigin = configuredOrigin ?? 'http://' + host;
  if (request.headers.origin !== undefined && request.headers.origin !== expectedOrigin)
    throw new TeamStoreError(
      403,
      'forbidden',
      'The request Origin is not configured for this service.',
    );
  if (request.headers['sec-fetch-site'] === 'cross-site' && !allowNavigation)
    throw new TeamStoreError(403, 'forbidden', 'Cross-site requests are not supported.');
  // Forwarded headers deliberately do not select trust, host, origin or member identity.
}
function parseUrl(request: IncomingMessage): URL {
  const raw = request.url ?? '';
  if (
    raw.length > 8192 ||
    !raw.startsWith('/') ||
    raw.startsWith('//') ||
    /[\\\u0000-\u0020\u007f]/.test(raw)
  )
    invalid('Invalid request target.');
  try {
    return new URL(raw, 'http://clinx.invalid');
  } catch {
    return invalid('Invalid request target.');
  }
}
function queries(url: URL, allowed: string[]): void {
  for (const key of url.searchParams.keys()) {
    if (!allowed.includes(key) || url.searchParams.getAll(key).length !== 1)
      invalid('Unknown or repeated query parameter.');
  }
}
function pageOptions(url: URL): { limit?: number; cursor?: string } {
  const limit = url.searchParams.get('limit');
  const cursor = url.searchParams.get('cursor');
  if (limit !== null && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(limit))
    invalid('Page limit must be an integer between 1 and 50.');
  if (cursor !== null && (!cursor || cursor.length > 1024)) invalid('Invalid page cursor.');
  return {
    ...(limit === null ? {} : { limit: Number(limit) }),
    ...(cursor === null ? {} : { cursor }),
  };
}
function workOptions(url: URL): TeamWorkQuery {
  const value = {
    ...pageOptions(url),
    ...(url.searchParams.has('q') ? { q: url.searchParams.get('q') } : {}),
    ...(url.searchParams.has('view') ? { view: url.searchParams.get('view') } : {}),
    ...(url.searchParams.has('project') ? { project: url.searchParams.get('project') } : {}),
  };
  const parsed = teamWorkQuerySchema.safeParse(value);
  if (!parsed.success) invalid('Use a valid work query, view and project.');
  return parsed.data;
}
async function workProjectScope(
  directory: string,
  credential: string,
  project: string | undefined,
  space: string,
): Promise<TeamWorkProjectScope | undefined> {
  if (!project) return undefined;
  const access = { mode: 'team' as const, credential, space };
  if (project === 'unassigned') {
    const catalog = await readProductCatalog(directory, access);
    return {
      id: project,
      revision: catalog.revision,
      workIds: catalog.projects.flatMap((item) => item.workIds),
      exclude: true,
    };
  }
  const record = await readProductProject(directory, project, access);
  return { id: record.id, revision: record.revision, workIds: record.workIds };
}
function eventsOptions(url: URL): {
  limit?: number;
  cursor?: string;
  kind?: TeamEventKind;
  order?: 'asc' | 'desc';
} {
  const kind = url.searchParams.get('kind');
  const order = url.searchParams.get('order');
  if (kind !== null && !teamEventKindSchema.safeParse(kind).success) invalid('Invalid event kind.');
  if (order !== null && order !== 'asc' && order !== 'desc') invalid('Invalid event order.');
  return {
    ...pageOptions(url),
    ...(kind === null ? {} : { kind: kind as TeamEventKind }),
    ...(order === null ? {} : { order }),
  };
}
function body(request: IncomingMessage): Promise<unknown> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers['content-type'] ?? ''))
    invalid('Use application/json with UTF-8 encoding.');
  if (
    request.headers['content-encoding'] !== undefined &&
    request.headers['content-encoding'] !== 'identity'
  )
    invalid('Compressed request bodies are not supported.');
  const length = request.headers['content-length'];
  if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > MAX_BODY_BYTES))
    throw new TeamStoreError(413, 'too_large', 'The request body exceeds 1 MiB.');
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [];
    let size = 0;
    let finished = false;
    const timer = setTimeout(
      () => finish(new TeamStoreError(400, 'invalid_request', 'The request body timed out.')),
      5000,
    );
    timer.unref();
    function finish(error?: Error, value?: unknown): void {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chunks = [];
      if (error) {
        request.resume();
        reject(error);
      } else resolve(value);
    }
    request.on('data', (chunk: Buffer | string) => {
      if (finished) return;
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += bytes.length;
      if (size > MAX_BODY_BYTES) {
        finish(new TeamStoreError(413, 'too_large', 'The request body exceeds 1 MiB.'));
        return;
      }
      chunks.push(bytes);
    });
    request.once('end', () => {
      if (finished) return;
      try {
        const bytes = Buffer.concat(chunks);
        const text = bytes.toString('utf8');
        if (!Buffer.from(text, 'utf8').equals(bytes))
          invalid('The JSON request must use valid UTF-8.');
        finish(undefined, JSON.parse(text) as unknown);
      } catch {
        finish(
          new TeamStoreError(400, 'invalid_request', 'The request must contain valid UTF-8 JSON.'),
        );
      }
    });
    request.once('error', () =>
      finish(new TeamStoreError(400, 'invalid_request', 'The request body was interrupted.')),
    );
    request.once('aborted', () =>
      finish(new TeamStoreError(400, 'invalid_request', 'The request body was interrupted.')),
    );
  });
}

function binaryBody(request: IncomingMessage): Promise<Buffer> {
  if ((request.headers['content-type'] ?? '').toLowerCase() !== 'application/octet-stream')
    invalid('Use application/octet-stream for an attachment.');
  if (
    request.headers['content-encoding'] !== undefined &&
    request.headers['content-encoding'] !== 'identity'
  )
    invalid('Compressed request bodies are not supported.');
  const maximum = 8 * 1024 * 1024;
  const length = request.headers['content-length'];
  if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > maximum))
    throw new TeamStoreError(413, 'too_large', 'The attachment exceeds 8 MiB.');
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [],
      size = 0,
      finished = false;
    const timer = setTimeout(
      () => finish(new TeamStoreError(400, 'invalid_request', 'The upload timed out.')),
      30_000,
    );
    timer.unref();
    function finish(error?: Error, value?: Buffer) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      chunks = [];
      if (error) {
        request.resume();
        reject(error);
      } else resolve(value!);
    }
    request.on('data', (chunk: Buffer | string) => {
      if (finished) return;
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      size += bytes.length;
      if (size > maximum) {
        finish(new TeamStoreError(413, 'too_large', 'The attachment exceeds 8 MiB.'));
        return;
      }
      chunks.push(bytes);
    });
    request.once('end', () => {
      if (!finished) finish(undefined, Buffer.concat(chunks));
    });
    request.once('error', () =>
      finish(new TeamStoreError(400, 'invalid_request', 'The upload was interrupted.')),
    );
    request.once('aborted', () =>
      finish(new TeamStoreError(400, 'invalid_request', 'The upload was interrupted.')),
    );
  });
}
type BrowserSession = { credential: string; expiresAt: number };

/**
 * An optional collaboration store, never an execution host. publicOrigin describes
 * an already-configured HTTPS reverse proxy; the listener itself remains loopback.
 */
export async function startTeamServer(
  directory: string,
  options: {
    port?: number;
    publicOrigin?: string;
    locale?: 'en' | 'zh-CN';
    page?: { html: string; contentSecurityPolicy: string };
  } = {},
): Promise<{
  url: string;
  origin: string;
  port: number;
  createBrowserSession(credential: string): Promise<{ href: string; expiresAt: string }>;
  close(): Promise<void>;
}> {
  const requestedPort = options.port ?? 0;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535)
    invalid('Port must be an integer between 0 and 65535.');
  const configuredOrigin = publicOrigin(options.publicOrigin);
  // Fail before listening if the private store has not been initialized or is unsafe.
  const storageRoot = await realpath(directory);
  const storageBinding = await selectedTeamPostgres(storageRoot);
  const pinnedOperation = <T>(action: () => Promise<T>) =>
    withPinnedTeamStorage(directory, storageRoot, storageBinding, action);
  const readOperation = <T>(action: () => Promise<T>) =>
    storageBinding ? withTeamPostgresRead(storageRoot, storageBinding, action) : action();
  await pinnedOperation(() => readOperation(() => listTeamMembers(directory)));
  let port = requestedPort;
  let active = 0;

  const tickets = new Map<string, BrowserSession>();
  const sessions = new Map<string, BrowserSession>();
  let cookieName: string | undefined;
  let closing: Promise<void> | undefined;
  const createBrowserSession = async (token: string) => {
    if (closing) throw new TeamStoreError(503, 'busy', 'The team service is closing.');
    const identity = await pinnedOperation(() =>
      readOperation(() => getTeamIdentity(directory, token)),
    );
    cookieName = 'clinx_team_' + identity.workspace.id.replace(/-/g, '');
    for (const table of [tickets, sessions])
      for (const [key, value] of table) if (value.expiresAt <= Date.now()) table.delete(key);
    if (tickets.size >= 64)
      throw new TeamStoreError(
        429,
        'busy',
        'Too many browser handoffs are pending. Use an existing link or wait for it to expire.',
      );
    const ticket = randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 30_000;
    tickets.set(sha256(ticket), { credential: token, expiresAt });
    const origin = configuredOrigin ?? 'http://127.0.0.1:' + port;
    return {
      href: origin + '/session?ticket=' + ticket,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  };
  const cookie = (value: string, maximumAge: number) =>
    cookieName +
    '=' +
    value +
    '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' +
    maximumAge +
    (configuredOrigin ? '; Secure' : '');

  const server = createServer((request, response) => {
    commonHeaders(response);
    if (active >= MAX_ACTIVE) {
      request.resume();
      json(response, 503, {
        error: {
          code: 'busy',
          message: 'The team service is busy; reconcile outstanding requests before retrying.',
        },
      });
      return;
    }
    active++;
    const handle = async (): Promise<void> => {
      const url = parseUrl(request);
      const pathname = url.pathname;
      const publicNavigation =
        request.method === 'GET' &&
        request.headers['sec-fetch-mode'] === 'navigate' &&
        request.headers['sec-fetch-dest'] === 'document' &&
        (pathname === '/' ||
          pathname === '/app' ||
          pathname.startsWith('/app/') ||
          pathname === '/session');
      checkHeaders(request, configuredOrigin, port, publicNavigation);

      if (pathname === '/session' && request.method === 'GET') {
        queries(url, ['ticket']);
        const ticket = url.searchParams.get('ticket') ?? '';
        const hash = /^[a-f0-9]{64}$/.test(ticket) ? sha256(ticket) : '';
        const saved = tickets.get(hash);
        tickets.delete(hash);
        if (!saved || saved.expiresAt <= Date.now() || !cookieName)
          throw new TeamStoreError(
            401,
            'unauthorized',
            'This browser handoff expired or was already used. Open the team again from your local workspace.',
          );
        await getTeamIdentity(directory, saved.credential);
        const now = Date.now();
        for (const [key, session] of sessions) if (session.expiresAt <= now) sessions.delete(key);
        const previousCookies = (request.headers.cookie ?? '')
          .split(';')
          .map((value) => value.trim())
          .filter((value) => value.startsWith(cookieName + '='));
        const previousSecret =
          previousCookies.length === 1 ? previousCookies[0]!.slice(cookieName.length + 1) : '';
        const previousHash = /^[a-f0-9]{64}$/.test(previousSecret) ? sha256(previousSecret) : '';
        const replacing = sessions.has(previousHash);
        if (sessions.size - (replacing ? 1 : 0) >= 256)
          throw new TeamStoreError(
            429,
            'busy',
            'Too many browser sessions are active. Sign out an existing session or wait for it to expire.',
          );
        const secret = randomBytes(32).toString('hex');
        // Authentication has succeeded; replace this browser's session without an async gap.
        if (replacing) sessions.delete(previousHash);
        sessions.set(sha256(secret), {
          credential: saved.credential,
          expiresAt: now + 8 * 60 * 60 * 1000,
        });
        response.statusCode = 303;
        response.setHeader('Set-Cookie', cookie(secret, 8 * 60 * 60));
        response.setHeader('Location', '/app#session=1');
        response.setHeader('Content-Length', '0');
        response.end();
        return;
      }

      if (
        (pathname === '/' ||
          pathname === '/app' ||
          pathname.startsWith('/app/') ||
          pathname === '/legacy') &&
        request.method === 'GET'
      ) {
        // Product tabs and filters belong to the client router; no data is embedded here.
        if (!pathname.startsWith('/app')) queries(url, []);
        const html =
          pathname !== '/legacy'
            ? productHtml(options.locale, 'team')
            : (options.page?.html ?? DEFAULT_PAGE);
        response.statusCode = 200;
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader(
          'Content-Security-Policy',
          pathname !== '/legacy'
            ? productPolicy
            : (options.page?.contentSecurityPolicy ?? EMPTY_POLICY),
        );
        response.setHeader('Content-Length', Buffer.byteLength(html));
        response.end(html);
        return;
      }
      if (request.method === 'GET' && pathname.startsWith('/product-assets/')) {
        queries(url, []);
        if (await serveProductAsset(response, pathname)) return;
      }
      if (!pathname.startsWith('/api/team/') && !pathname.startsWith('/api/product/')) {
        json(response, 404, { error: { code: 'not_found', message: 'Unknown team endpoint.' } });
        return;
      }
      const token = credential(request, sessions, cookieName);
      // Even unknown API routes require a current member; mutations recheck under the writer lock.
      const { identity: me, catalogSpace } = await getTeamCatalogIdentity(directory, token);

      if (pathname === '/api/team/browser-session' && request.method === 'POST') {
        queries(url, []);
        const given = await body(request);
        if (
          !given ||
          typeof given !== 'object' ||
          Array.isArray(given) ||
          Object.keys(given).length
        )
          invalid('Browser handoff requests use an empty JSON object.');
        json(response, 200, await createBrowserSession(token));
        return;
      }
      if (pathname === '/api/team/session/logout' && request.method === 'POST') {
        queries(url, []);
        if (cookieName) {
          for (const entry of (request.headers.cookie ?? '')
            .split(';')
            .map((value) => value.trim()))
            if (entry.startsWith(cookieName + '='))
              sessions.delete(sha256(entry.slice(cookieName.length + 1)));
          response.setHeader('Set-Cookie', cookie('', 0));
        }
        json(response, 200, { signedOut: true });
        return;
      }
      if (pathname.startsWith('/api/product/artifacts')) {
        queries(url, []);
        const result = await handleProductTeamArtifactRequest({
          root: directory,
          credential: token,
          method: request.method ?? 'GET',
          pathname,
          ...(request.method === 'POST'
            ? {
                body: await binaryBody(request),
                ...(typeof request.headers['x-clinx-file-name'] === 'string'
                  ? { fileName: request.headers['x-clinx-file-name'] }
                  : {}),
                ...(typeof request.headers['x-clinx-media-type'] === 'string'
                  ? { mediaType: request.headers['x-clinx-media-type'] }
                  : {}),
              }
            : {}),
        });
        if (result) {
          if (Buffer.isBuffer(result.body)) {
            response.writeHead(result.status, result.headers);
            response.end(result.body);
          } else json(response, result.status, result.body);
          return;
        }
      }

      if (pathname.startsWith('/api/product/')) {
        const result = await handleProductCatalogRequest({
          root: directory,
          method: request.method ?? 'GET',
          pathname,
          searchParams: url.searchParams,
          access: { mode: 'team', credential: token, space: catalogSpace },
          allowWrites: true,
          ...(['POST', 'PATCH'].includes(request.method ?? '')
            ? { body: await body(request) }
            : {}),
        });
        if (result) {
          json(response, result.status, result.body);
          return;
        }
      }
      if (pathname === '/api/team/me' && request.method === 'GET') {
        queries(url, []);
        json(response, 200, me);
        return;
      }
      if (pathname === '/api/team/workspace' && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamWorkspace(directory, token));
        return;
      }
      if (pathname === '/api/team/workspace' && request.method === 'PATCH') {
        queries(url, []);
        json(response, 200, await updateTeamWorkspace(directory, token, await body(request)));
        return;
      }
      const workspaceRequestRoute = /^\/api\/team\/workspace\/requests\/([a-f0-9-]{36})$/.exec(
        pathname,
      );
      if (workspaceRequestRoute?.[1] && request.method === 'GET') {
        queries(url, []);
        json(
          response,
          200,
          await getTeamWorkspaceRequest(directory, token, workspaceRequestRoute[1]),
        );
        return;
      }
      if (pathname === '/api/team/members' && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamMemberDirectory(directory, token));
        return;
      }

      if (pathname === '/api/team/members' && request.method === 'POST') {
        queries(url, []);
        json(
          response,
          201,
          await administerTeamMember(directory, token, 'create', undefined, await body(request)),
        );
        return;
      }
      const memberRoute =
        /^\/api\/team\/members\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})(?:\/(rotate|revoke))?$/.exec(
          pathname,
        );
      if (
        memberRoute?.[1] &&
        ((request.method === 'PATCH' && !memberRoute[2]) ||
          (request.method === 'POST' &&
            (memberRoute[2] === 'rotate' || memberRoute[2] === 'revoke')))
      ) {
        queries(url, []);
        const operation =
          memberRoute[2] === 'rotate'
            ? 'rotate'
            : memberRoute[2] === 'revoke'
              ? 'revoke'
              : 'update';
        json(
          response,
          200,
          await administerTeamMember(
            directory,
            token,
            operation,
            memberRoute[1],
            await body(request),
          ),
        );
        return;
      }
      if (pathname === '/api/team/work' && request.method === 'GET') {
        queries(url, ['limit', 'cursor', 'q', 'view', 'project']);
        const options = workOptions(url);
        const scope = options.project
          ? await workProjectScope(directory, token, options.project, catalogSpace)
          : undefined;
        json(response, 200, await listTeamWork(directory, token, options, scope));
        return;
      }
      if (pathname === '/api/team/requirements') {
        if (request.method === 'GET') {
          queries(url, ['limit', 'cursor']);
          json(response, 200, await listTeamRequirements(directory, token, pageOptions(url)));
        } else if (request.method === 'POST') {
          queries(url, []);
          json(response, 200, await createTeamRequirement(directory, token, await body(request)));
        } else
          json(response, 405, {
            error: { code: 'method_not_allowed', message: 'Method not allowed.' },
          });
        return;
      }
      const selectedCandidate =
        /^\/api\/team\/requirements\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})\/candidates\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})$/.exec(
          pathname,
        );
      if (selectedCandidate && request.method === 'GET') {
        queries(url, ['digest']);
        json(
          response,
          200,
          await getTeamCandidate(
            directory,
            token,
            selectedCandidate[1]!,
            selectedCandidate[2]!,
            url.searchParams.get('digest') ?? undefined,
          ),
        );
        return;
      }
      const match =
        /^\/api\/team\/requirements\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})(?:\/(events|requests|revisions|candidates|decisions|feedback|responsibility|feedback-handling|work)(?:\/([a-fA-F0-9-]{36}))?)?$/.exec(
          pathname,
        );
      if (!match?.[1]) {
        json(response, 404, { error: { code: 'not_found', message: 'Unknown team endpoint.' } });
        return;
      }
      const id = match[1];
      const operation = match[2];
      const requestId = match[3];
      if (operation === 'work' && !requestId && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamWork(directory, token, id));
      } else if (operation === 'events' && !requestId && request.method === 'GET') {
        queries(url, ['limit', 'cursor', 'kind', 'order']);
        json(response, 200, await listTeamEvents(directory, token, id, eventsOptions(url)));
      } else if (operation === 'events' && requestId && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamEvent(directory, token, id, requestId));
      } else if (operation === 'responsibility' && !requestId && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamResponsibility(directory, token, id));
      } else if (operation === 'feedback-handling' && !requestId && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamFeedbackHandling(directory, token, id));
      } else if (operation === 'requests' && requestId && request.method === 'GET') {
        queries(url, []);
        json(response, 200, await getTeamRequestReceipt(directory, token, id, requestId));
      } else if (!operation && request.method === 'GET') {
        queries(url, []);
        const result = await getTeamRequirement(directory, token, id);
        json(response, 200, result);
      } else if (
        request.method === 'POST' &&
        !requestId &&
        [
          'revisions',
          'candidates',
          'decisions',
          'feedback',
          'responsibility',
          'feedback-handling',
        ].includes(operation ?? '')
      ) {
        queries(url, []);
        const value = await body(request);
        const result =
          operation === 'revisions'
            ? await reviseTeamRequirement(directory, token, id, value)
            : operation === 'candidates'
              ? await addTeamCandidate(directory, token, id, value)
              : operation === 'decisions'
                ? await addTeamDecision(directory, token, id, value)
                : operation === 'responsibility'
                  ? await changeTeamResponsibility(directory, token, id, value)
                  : operation === 'feedback-handling'
                    ? await addTeamFeedbackHandling(directory, token, id, value)
                    : await addTeamFeedback(directory, token, id, value);
        json(response, 200, result);
      } else
        json(response, 405, {
          error: { code: 'method_not_allowed', message: 'Method not allowed.' },
        });
    };
    void pinnedOperation(async () => {
      const path = parseUrl(request).pathname;
      return request.method === 'GET' && (path === '/session' || path.startsWith('/api/'))
        ? readOperation(handle)
        : handle();
    })
      .catch((error: unknown) => {
        request.resume();
        if (response.writableEnded || response.destroyed) return;
        if (error instanceof TeamStoreError) {
          if (error.status === 401)
            response.setHeader('WWW-Authenticate', 'Bearer realm="clinx-team"');
          json(response, error.status, { error: { code: error.code, message: error.message } });
        } else {
          // Do not return filesystem paths, credential data or untrusted exception text.
          json(response, 500, {
            error: {
              code: 'internal_error',
              message:
                'The team service could not complete this request. Inspect it locally and reconcile the request receipt.',
            },
          });
        }
      })
      .finally(() => {
        active--;
      });
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  server.maxRequestsPerSocket = 100;
  server.maxHeadersCount = 50;
  server.maxConnections = 64;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('The team service did not obtain a loopback listener.');
  }
  port = address.port;
  const origin = configuredOrigin ?? 'http://127.0.0.1:' + port;
  return {
    url: origin + '/',
    origin,
    port,
    createBrowserSession,
    close: () => {
      tickets.clear();
      sessions.clear();
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error?: Error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      });
      return closing;
    },
  };
}
