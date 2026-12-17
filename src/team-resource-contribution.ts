import { opendir, realpath } from 'node:fs/promises';
import { z } from 'zod';
import { boundedPath, canonical, sha256, withLock } from './files.js';
import {
  teamResourceContributionLocalInputSchema,
  teamResourceContributionLocalApplySchema,
  teamResourceContributionViewSchema,
  productResourceDetailSchema,
  teamUuidSchema,
  teamIdSchema,
  type TeamResourceContributionLocalInput,
} from './schema.js';
import {
  openTeamClient,
  optionalTeamLocal,
  writeTeamLocal,
  type TeamClient,
} from './team-client.js';
import { TeamResponseError } from './team-share.js';
import { readResourceReview } from './resource-learning.js';
import { readProductMaterial, ProductMaterialError } from './product-materials.js';
import { buildProductResourceSkillFiles } from './product-resource-skill.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const bindingSchema = z.strictObject({
  version: z.literal(1),
  root: z.string(),
  input: teamResourceContributionLocalInputSchema,
  connectionId: teamUuidSchema,
  connectionDigest: hash,
  teamId: teamUuidSchema,
  memberId: teamIdSchema,
});
const savedSchema = z.strictObject({ binding: bindingSchema, digest: hash });
type Binding = z.infer<typeof bindingSchema>;
type Saved = z.infer<typeof savedSchema>;
const conflict = (message: string): never => {
  throw new ProductMaterialError(message, 409);
};
const file = (id: string) =>
  '.clinx/product-materials/team-contributions/' + teamUuidSchema.parse(id) + '.json';
const endpoint = (resourceId: string, id?: string) =>
  '/api/product/resources/' +
  teamUuidSchema.parse(resourceId) +
  '/contributions' +
  (id ? '/' + teamUuidSchema.parse(id) : '');
async function original(root: string, id: string) {
  const saved = await optionalTeamLocal(root, file(id), savedSchema);
  if (
    saved &&
    (saved.binding.root !== root ||
      saved.binding.input.contribution.id !== id ||
      saved.digest !== sha256(canonical(saved.binding)))
  )
    return conflict('Original team contribution journal changed.');
  return saved;
}
async function clientFor(root: string, binding: Binding) {
  const client = await openTeamClient(root, binding.connectionId);
  if (
    client.record.digest !== binding.connectionDigest ||
    client.identity.workspace.id !== binding.teamId ||
    client.identity.member.id !== binding.memberId ||
    client.identity.member.credentialVersion !== client.record.target.credentialVersion
  )
    return conflict('Original contribution team connection or member changed.');
  return client;
}
async function plan(root: string, input: TeamResourceContributionLocalInput) {
  const review = await readResourceReview(root, input.taskId, input.reviewId);
  const binding = review.record.binding,
    source = binding.source;
  if (
    review.digest !== input.reviewDigest ||
    source.resourceId !== input.contribution.resourceId ||
    !binding.review.improvement?.trim() ||
    !source.connectionId ||
    !source.connectionDigest ||
    !source.teamId
  )
    return conflict(
      'Select an exact saved connected-team resource review with an improvement suggestion.',
    );
  const historical = await readProductMaterial(root, binding.review.snapshotId);
  if (
    historical.origin.kind !== 'resource' ||
    historical.contentDigest !== binding.review.contentDigest ||
    historical.origin.resourceId !== source.resourceId ||
    historical.origin.revision !== source.revision ||
    historical.origin.resourceDigest !== source.resourceDigest ||
    historical.origin.connectionId !== source.connectionId ||
    historical.origin.connectionDigest !== source.connectionDigest ||
    historical.origin.teamId !== source.teamId ||
    !historical.origin.memberId
  )
    return conflict('The historical reviewed source does not match the original team binding.');
  const target = bindingSchema.parse({
    version: 1,
    root,
    input,
    connectionId: source.connectionId,
    connectionDigest: source.connectionDigest,
    teamId: source.teamId,
    memberId: historical.origin.memberId,
  });
  const client = await clientFor(root, target);
  if (client.identity.member.role === 'viewer')
    throw new ProductMaterialError('Read-only members cannot submit a contribution.', 403);
  const detail = productResourceDetailSchema.parse(
    await client.get('/api/product/resources/' + source.resourceId),
  );
  const current = detail.resource,
    payload = input.contribution;
  if (
    current.id !== source.resourceId ||
    detail.digest !== sha256(canonical(current)) ||
    detail.digest !== payload.expectedDigest ||
    current.revision !== payload.expectedRevision ||
    current.status !== 'active' ||
    current.type !== historical.origin.resourceType ||
    !['skill', 'knowledge'].includes(current.type) ||
    current.gitSkillSource
  )
    return conflict(
      'The original team resource changed or is not a supported manually maintained resource.',
    );
  if (current.content === payload.content) return conflict('The proposed content is unchanged.');
  if (current.type === 'skill')
    buildProductResourceSkillFiles(
      { ...current, content: payload.content, revision: current.revision + 1 },
      payload.expectedDigest,
    );
  // No private review data is a wire field. The credential guard also rejects
  // accidental selection of the current connection credential.
  client.guard(payload);
  const saved = { binding: target, digest: sha256(canonical(target)) };
  return {
    saved,
    client,
    preview: {
      previewDigest: saved.digest,
      teamName: client.identity.workspace.name,
      teamId: target.teamId,
      memberId: target.memberId,
      memberName: client.identity.member.name,
      reviewedRevision: source.revision,
      oldContent: historical.content,
      currentContent: current.content,
      payload,
      applied: false as const,
      executed: false as const,
    },
  };
}
function verified(saved: Saved, value: unknown) {
  const view = teamResourceContributionViewSchema.parse(value),
    binding = saved.binding;
  if (
    view.digest !== sha256(canonical(view.proposal)) ||
    view.proposal.teamId !== binding.teamId ||
    view.proposal.author.id !== binding.memberId ||
    canonical(view.proposal.input) !== canonical(binding.input.contribution)
  )
    return conflict(
      'The remote contribution receipt does not match the explicitly shared original request.',
    );
  return { state: 'observed' as const, view, executed: false as const };
}
async function observe(saved: Saved, client: TeamClient) {
  try {
    return verified(
      saved,
      await client.get(
        endpoint(saved.binding.input.contribution.resourceId, saved.binding.input.contribution.id),
      ),
    );
  } catch (error) {
    if (error instanceof TeamResponseError && error.rejected && error.status === 404)
      return { state: 'not-found' as const, view: null, executed: false as const };
    throw error;
  }
}
export async function previewTeamResourceContribution(root: string, value: unknown) {
  root = await realpath(root);
  return (await plan(root, teamResourceContributionLocalInputSchema.parse(value))).preview;
}
/** A local history scan never calls a team or reads private review bodies. */
export async function listTeamResourceContributionSubmissions(
  root: string,
  taskId: string,
  reviewId: string,
  reviewDigest: string,
) {
  root = await realpath(root);
  teamIdSchema.parse(taskId);
  teamUuidSchema.parse(reviewId);
  hash.parse(reviewDigest);
  const folder = '.clinx/product-materials/team-contributions';
  const items = [];
  let scanned = 0,
    issueCount = 0,
    truncated = false;
  try {
    for await (const entry of await opendir(await boundedPath(root, folder))) {
      if (++scanned > 256) {
        truncated = true;
        break;
      }
      const match = /^([a-f0-9-]{36})\.json$/.exec(entry.name);
      if (!entry.isFile() || !match) {
        issueCount++;
        continue;
      }
      try {
        const saved = await original(root, match[1]!);
        if (!saved) {
          issueCount++;
          continue;
        }
        const { input, teamId } = saved.binding;
        if (
          input.taskId === taskId &&
          input.reviewId === reviewId &&
          input.reviewDigest === reviewDigest
        )
          items.push({
            id: input.contribution.id,
            resourceId: input.contribution.resourceId,
            revision: input.contribution.expectedRevision,
            summary: input.contribution.summary,
            teamId,
          });
      } catch {
        issueCount++;
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  return { items: items.slice(0, 30), truncated: truncated || items.length > 30, issueCount };
}
export async function inspectTeamResourceContribution(root: string, id: string) {
  root = await realpath(root);
  const saved = await original(root, id);
  if (!saved) return { state: 'absent' as const, view: null, executed: false as const };
  return observe(saved, await clientFor(root, saved.binding));
}
export async function applyTeamResourceContribution(root: string, value: unknown) {
  root = await realpath(root);
  const given = teamResourceContributionLocalApplySchema.parse(value),
    { previewDigest, ...input } = given;
  const id = input.contribution.id;
  let saved = await original(root, id);
  if (saved) {
    if (saved.digest !== previewDigest || canonical(saved.binding.input) !== canonical(input))
      return conflict('The original contribution ID belongs to a different reviewed request.');
    const seen = await observe(saved, await clientFor(root, saved.binding));
    if (seen.state === 'observed') return seen;
  }
  const current = await plan(root, input);
  if (current.saved.digest !== previewDigest)
    return conflict('Team, resource or review changed. Review a new preview.');
  if (!saved) {
    saved = await withLock(root, async () => {
      const old = await original(root, id);
      if (old) return old;
      await writeTeamLocal(root, file(id), current.saved);
      return current.saved;
    });
  }
  if (canonical(saved) !== canonical(current.saved))
    return conflict('Another writer reserved a different contribution.');
  // Send only the exact separately reviewed shared payload; the local journal,
  // task/review ID, connection and evidence do not cross the team boundary.
  const client = await clientFor(root, saved.binding);
  return verified(
    saved,
    await client.post(endpoint(input.contribution.resourceId), input.contribution),
  );
}
