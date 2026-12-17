import { z } from 'zod';
import {
  continueProductTeamPublication,
  inspectProductTeamPublication,
  listProductTeamPublications,
  previewProductTeamPublication,
  ProductTeamPublicationError,
  productTeamVerificationChoices,
  submitProductTeamPublication,
} from './product-team-publication.js';

const envelope = z.strictObject({
  input: z.unknown(),
  expectedPreviewDigest: z.string().regex(/^[a-f0-9]{64}$/),
});
const continuation = z.strictObject({ expectedDigest: z.string().regex(/^[a-f0-9]{64}$/) });
type Request = {
  root: string;
  taskId: string;
  pathname: string;
  method: string;
  readBody: () => Promise<unknown>;
};
/** Called after the existing task, owner, origin and team-write admission checks. */
export async function productTeamPublicationRoute(request: Request) {
  const prefix = '/api/team/publications';
  if (request.pathname !== prefix && !request.pathname.startsWith(prefix + '/')) return null;
  const { root, taskId, pathname, method } = request;
  try {
    const verification =
      /^\/api\/team\/publications\/verification\/([a-f0-9-]{36})\/([a-f0-9]{64})$/.exec(pathname);
    if (verification && method === 'GET')
      return {
        status: 200,
        body: await productTeamVerificationChoices(
          root,
          taskId,
          verification[1]!,
          verification[2]!,
        ),
      };
    if (pathname === prefix && method === 'GET')
      return { status: 200, body: await listProductTeamPublications(root, taskId) };
    if (pathname === prefix + '/preview' && method === 'POST')
      return {
        status: 200,
        body: await previewProductTeamPublication(root, taskId, await request.readBody()),
      };
    if (pathname === prefix && method === 'POST') {
      const parsed = envelope.safeParse(await request.readBody());
      if (!parsed.success)
        return {
          status: 400,
          body: { error: 'Invalid file submission envelope', notRecorded: true },
        };
      return {
        status: 200,
        body: await submitProductTeamPublication(
          root,
          taskId,
          parsed.data.input,
          parsed.data.expectedPreviewDigest,
        ),
      };
    }
    const match =
      /^\/api\/team\/publications\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(\/continue)?$/.exec(
        pathname,
      );
    if (match && method === 'GET' && !match[2])
      return { status: 200, body: await inspectProductTeamPublication(root, taskId, match[1]!) };
    if (match?.[2] && method === 'POST') {
      const input = continuation.parse(await request.readBody());
      return {
        status: 200,
        body: await continueProductTeamPublication(root, taskId, match[1]!, input.expectedDigest),
      };
    }
    return { status: 405, body: { error: 'Use the file submission action shown by the product.' } };
  } catch (error) {
    return {
      status: 409,
      body: {
        error:
          error instanceof Error
            ? error.message.slice(0, 2048)
            : 'The file submission could not be confirmed.',
        ...(error instanceof ProductTeamPublicationError && error.notRecorded
          ? { notRecorded: true }
          : {}),
      },
    };
  }
}
