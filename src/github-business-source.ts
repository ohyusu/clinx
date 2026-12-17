import { z } from 'zod';
import { canonical, sha256 } from './files.js';
import {
  existingMaterialRead,
  materialId,
  materialTask,
  materialTaskId,
  ProductMaterialError,
  saveProductMaterial,
} from './product-materials.js';

export const MAX_GITHUB_ISSUE_BYTES = 256 * 1024;
export function githubIssueIdentity(value: string) {
  if (value !== value.trim() || /[\\\s%]/.test(value))
    throw new ProductMaterialError(
      'Use a complete public https://github.com/owner/repository/issues/number URL.',
    );
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})\/issues\/([1-9][0-9]{0,14})\/?(?:#[A-Za-z0-9_-]+)?$/.exec(
      value,
    );
  if (!match || ['.', '..'].includes(match[2]!))
    throw new ProductMaterialError(
      'Only public github.com issue URLs are supported. Other URLs remain references.',
    );
  const owner = match[1]!.toLowerCase(),
    repository = match[2]!.toLowerCase();
  const number = Number(match[3]);
  if (!Number.isSafeInteger(number))
    throw new ProductMaterialError('Issue number is outside the supported range.');
  const path = owner + '/' + repository;
  return {
    url: 'https://github.com/' + path + '/issues/' + number,
    apiUrl: 'https://api.github.com/repos/' + path + '/issues/' + number,
    repository: path,
    number,
    sourceKey: sha256(canonical({ kind: 'github-issue', repository: path, number })),
  };
}
const readSchema = z.strictObject({
  id: materialId,
  taskId: materialTaskId,
  url: z.string().max(2048),
});
const issueSchema = z.object({
  number: z.number().int().positive().safe(),
  html_url: z.string().max(2048),
  title: z.string().min(1).max(512),
  body: z
    .string()
    .max(96 * 1024)
    .nullable(),
  state: z.enum(['open', 'closed']),
  updated_at: z.string().datetime(),
  user: z.object({ login: z.string().max(100) }).nullable(),
});
/** One explicit, unauthenticated request. Never shares a team client's headers,
 * follows redirects, reads credentials, loads comments, or resolves linked URLs. */
export async function captureGithubIssue(
  root: string,
  value: unknown,
  services: { fetch?: typeof fetch; timeoutMs?: number } = {},
) {
  const input = readSchema.parse(value);
  const identity = githubIssueIdentity(input.url);
  const request = { kind: 'github-issue', taskId: input.taskId, url: identity.url };
  const previous = await existingMaterialRead(root, input.id, request);
  if (previous) return previous;
  await materialTask(root, input.taskId);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), services.timeoutMs ?? 15000);
  timer.unref?.();
  let bytes: Uint8Array;
  try {
    const response = await (services.fetch ?? fetch)(identity.apiUrl, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      signal: abort.signal,
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (response.redirected || (response.url && response.url !== identity.apiUrl))
      throw new ProductMaterialError(
        'GitHub redirected this source. Review the canonical issue URL before reading again.',
        409,
      );
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404)
        throw new ProductMaterialError(
          'This issue is unavailable publicly. Check the URL and visibility; no credentials are used.',
          404,
        );
      if ([403, 429].includes(response.status))
        throw new ProductMaterialError(
          'GitHub temporarily refused this public read or its rate limit was reached. Saved versions remain available.',
          503,
        );
      throw new ProductMaterialError(
        'GitHub could not return this issue (HTTP ' +
          response.status +
          '). Saved versions remain available.',
        502,
      );
    }
    if (!/application\/(?:[a-z0-9.+-]*\+)?json/i.test(response.headers.get('content-type') ?? ''))
      throw new ProductMaterialError('GitHub returned an unsupported response type.', 502);
    const declared = response.headers.get('content-length');
    if (declared && (!/^[0-9]+$/.test(declared) || Number(declared) > MAX_GITHUB_ISSUE_BYTES)) {
      await response.body?.cancel();
      throw new ProductMaterialError('The issue response exceeds the 256 KiB read limit.', 413);
    }
    if (!response.body) throw new ProductMaterialError('GitHub returned an empty response.', 502);
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > MAX_GITHUB_ISSUE_BYTES)
          throw new ProductMaterialError('The issue response exceeds the 256 KiB read limit.', 413);
        chunks.push(next.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
    bytes = Buffer.concat(chunks, size);
  } catch (error) {
    if (error instanceof ProductMaterialError) throw error;
    throw new ProductMaterialError(
      abort.signal.aborted
        ? 'The public issue read timed out. Saved versions remain available.'
        : 'The public issue could not be read. Redirects and authenticated sources are not followed.',
      502,
    );
  } finally {
    clearTimeout(timer);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new ProductMaterialError('GitHub returned invalid JSON.', 502);
  }
  if (raw && typeof raw === 'object' && 'pull_request' in raw)
    throw new ProductMaterialError(
      'This URL identifies a pull request. This reader currently supports issues only.',
    );
  const issue = issueSchema.parse(raw);
  if (issue.number !== identity.number || githubIssueIdentity(issue.html_url).url !== identity.url)
    throw new ProductMaterialError(
      'GitHub returned a different issue identity. Review the source URL.',
      409,
    );
  return saveProductMaterial(
    root,
    {
      id: input.id,
      taskId: input.taskId,
      sourceKey: identity.sourceKey,
      title: issue.title,
      content: issue.body ?? '',
      origin: {
        kind: 'github-issue',
        url: identity.url,
        repository: identity.repository,
        number: identity.number,
        updatedAt: issue.updated_at,
        state: issue.state,
        author: issue.user?.login ?? '',
      },
    },
    request,
  );
}
