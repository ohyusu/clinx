import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { readCandidate } from './experience-candidates.js';
import { readCandidateObservation } from './candidate-observations.js';
import { readTask } from './task.js';
import { openWorkspace } from './workspace.js';
import {
  teamCandidatePublicationInputSchema,
  teamCandidateReferenceSchema,
  teamCandidateSaveSchema,
  teamRequirementViewSchema,
  teamUuidSchema,
  receiptSchema,
} from './schema.js';
import { readTeamLink } from './team-links.js';
import { teamScopeForPublication } from './team-scope-adoption.js';
import { selectedVerificationContext } from './verification-context.js';
import {
  inspectTeamRemoteWrite,
  listTeamRemoteWrites,
  openTeamClient,
  readTeamRemoteWrite,
  readTeamRemoteWriteStatus,
  remoteWritePreview,
  submitTeamRemoteWrite,
  teamRequirementContentDigest,
  type TeamRemoteWrite,
} from './team-client.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const contextSchema = z.strictObject({
  kind: z.literal('team-candidate-publication'),
  linkId: teamUuidSchema,
  linkDigest: hash,
  local: z.strictObject({ workspaceId: z.string(), configDigest: hash, taskDigest: hash }),
  localCandidate: teamCandidatePublicationInputSchema.shape.candidate,
  capturedTaskDigest: hash,
  producer: z.unknown(),
  teamCandidate: teamCandidateReferenceSchema,
  urlReference: z.strictObject({
    url: z.string(),
    access: z.literal('not-checked'),
    loopback: z.boolean(),
  }),
});
export type TeamCandidatePublicationContext = z.infer<typeof contextSchema>;
function parsePublication(record: TeamRemoteWrite, expectedTaskId?: string) {
  if (record.operation !== 'candidate' || !record.taskId)
    throw new Error('This saved request is not a local candidate publication');
  if (expectedTaskId !== undefined && record.taskId !== expectedTaskId)
    throw new Error('This candidate publication belongs to another local task');
  const input = teamCandidatePublicationInputSchema.parse(record.input);
  const context = contextSchema.parse(record.context);
  const payload = teamCandidateSaveSchema.parse(record.payload);
  const { digest, trust: _trust, ...candidate } = context.teamCandidate;
  if (
    input.requestId !== record.requestId ||
    context.linkId !== input.linkId ||
    canonical(context.localCandidate) !== canonical(input.candidate) ||
    canonical(payload.candidate) !== canonical(candidate) ||
    payload.candidate.id !== record.requestId ||
    context.teamCandidate.digest !==
      sha256(canonical({ requirementId: record.requirementId, candidate })) ||
    digest !== context.teamCandidate.digest
  )
    throw new Error('The candidate publication mapping differs from its saved request');
  return { input, context, payload };
}
async function selectedCandidate(
  root: string,
  taskId: string,
  input: z.infer<typeof teamCandidatePublicationInputSchema>['candidate'],
) {
  const saved = await readCandidate(root, taskId, input.id);
  if (saved.state !== 'available' || !saved.manifest || saved.digest !== input.digest)
    throw new Error('The selected candidate archive is unavailable or has different exact bytes');
  const component = saved.manifest.input.components.find((item) => item.id === input.component);
  if (!component) throw new Error('The selected component is not declared by this candidate');
  const components = input.components ?? [input.component];
  if (
    !components.includes(input.component) ||
    new Set(components).size !== components.length ||
    components.some((id) => !saved.manifest!.input.components.some((item) => item.id === id))
  )
    throw new Error('The selected original result components are invalid.');
  if (input.observation) {
    const observed = await readCandidateObservation(root, taskId, input.observation.id);
    if (
      observed.state !== 'available' ||
      observed.digest !== input.observation.digest ||
      !observed.manifest ||
      canonical(observed.manifest.input.candidate) !==
        canonical({ id: input.id, digest: input.digest }) ||
      !components.every((id) => observed.components.some((row) => row.id === id))
    )
      throw new Error('The selected observation belongs to different candidate bytes or component');
  }
  return { saved, manifest: saved.manifest, component };
}
function validateComposition(
  input: z.infer<typeof teamCandidatePublicationInputSchema>,
  selected: Awaited<ReturnType<typeof selectedCandidate>>,
  origin: string,
) {
  const composition = input.composition;
  if (!composition) {
    if ((input.candidate.components?.length ?? 1) > 1)
      throw new Error(
        'A multiple-component result requires its fixed composition and all original file references.',
      );
    return;
  }
  if (
    canonical(composition.candidate) !==
    canonical({ id: input.candidate.id, digest: input.candidate.digest })
  )
    throw new Error('The composition belongs to different original candidate bytes.');
  const ids = input.candidate.components ?? [input.candidate.component];
  const components = selected.manifest.input.components
    .filter((item) => ids.includes(item.id))
    .map(({ id, title, dependsOn, artifacts }) => ({ id, title, dependsOn, artifacts }));
  if (canonical(composition.components) !== canonical(components))
    throw new Error(
      'The delivered components or their dependencies differ from the original manifest.',
    );
  for (const artifact of composition.artifacts) {
    const declaration = selected.manifest.input.artifacts.find((item) => item.id === artifact.id);
    const original =
      declaration?.kind === 'local'
        ? selected.manifest.originals.find((item) => item.id === declaration.original)
        : null;
    const owners = components
      .filter((item) => item.artifacts.includes(artifact.id))
      .map((item) => item.id);
    if (
      !original ||
      artifact.sha256 !== original.sha256 ||
      artifact.size !== original.bytes ||
      canonical(artifact.componentIds) !== canonical(owners) ||
      artifact.url !== origin + '/app/team/artifacts/' + artifact.teamArtifactId
    )
      throw new Error(
        'A delivered file differs from its fixed original bytes, component ownership or team location.',
      );
  }
  if (input.url !== composition.artifacts[0]?.url)
    throw new Error('The primary result entry must be the first file of the fixed composition.');
}

function loopbackUrl(value: string) {
  const host = new URL(value).hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    /^127\./.test(host) ||
    host === '[::1]' ||
    host === '::1' ||
    host === '0.0.0.0'
  );
}
async function publicationEvidence(
  root: string,
  link: Awaited<ReturnType<typeof readTeamLink>>,
  taskDigest: string,
  capturedTaskDigest: string,
  verification?: z.infer<typeof teamCandidatePublicationInputSchema>['verification'],
) {
  const adopted = await teamScopeForPublication(root, link);
  if (!adopted) {
    if (verification)
      throw new Error(
        'Adopt the reviewed team scope before associating check evidence with its acceptance items.',
      );
    return null;
  }
  if (adopted.taskDigest !== taskDigest || capturedTaskDigest !== taskDigest)
    throw new Error(
      'This result was captured before the current adopted task scope. Produce or explicitly capture a result for the current scope before publishing.',
    );
  const selected = verification
    ? await selectedVerificationContext(root, link.taskId, verification)
    : null;
  let dates: { startedAt: string; finishedAt: string } | undefined;
  if (selected) {
    const bytes = await readBounded(await boundedPath(root, selected.selection.receipt));
    if (sha256(bytes) !== selected.selection.digest)
      throw new Error('The selected check receipt changed.');
    const receipt = receiptSchema.parse(JSON.parse(bytes.toString('utf8')));
    dates = { startedAt: receipt.startedAt, finishedAt: receipt.finishedAt };
  }
  return {
    adopted,
    evidence: {
      contentDigest: adopted.scope.contentDigest,
      taskDigest,
      adoption: adopted.scope.adoption,
      items: adopted.scope.acceptance.map((item) => {
        const assessed = selected?.verdict.obligations.find(
          (entry) => entry.id === item.obligationId,
        );
        return {
          acceptanceId: item.id,
          obligationId: item.obligationId,
          disposition: assessed?.disposition ?? ('unresolved' as const),
          reason:
            assessed?.reason ??
            (selected
              ? 'The selected check record does not assess this mapped obligation.'
              : 'No check record was selected for this acceptance item; a scoped human review is still required.'),
        };
      }),
      ...(selected
        ? {
            verification: {
              receiptDigest: selected.selection.digest,
              claim: selected.selection.claim,
              applicability: selected.verdict.applicability,
              ...dates,
            },
          }
        : {}),
    },
  };
}

export async function previewTeamCandidatePublication(root: string, value: unknown) {
  const input = teamCandidatePublicationInputSchema.parse(value);
  const link = await readTeamLink(root, input.linkId);
  if (link.state !== 'saved')
    throw new Error('Complete the local work association before publishing a candidate');
  const workspace = await openWorkspace(root);
  const current = await readTask(workspace, link.taskId);
  const selected = await selectedCandidate(root, link.taskId, input.candidate);
  const scopeEvidence = await publicationEvidence(
    root,
    link,
    current.taskDigest,
    selected.manifest.capturedInputs.taskDigest,
    input.verification,
  );
  const client = await openTeamClient(root, link.connectionId);
  if (
    client.record.digest !== link.connectionDigest ||
    client.identity.workspace.id !== link.remote.teamId ||
    client.identity.member.id !== link.remote.memberId
  )
    throw new Error(
      'The candidate publication requires the exact member connection of this local link',
    );
  validateComposition(input, selected, client.record.origin);
  const remote = z
    .strictObject({ requirement: teamRequirementViewSchema, events: z.unknown() })
    .parse(await client.get('/api/team/requirements/' + link.requirementId));
  if (
    remote.requirement.id !== link.requirementId ||
    teamRequirementContentDigest(remote.requirement) !==
      (scopeEvidence?.adopted.scope.contentDigest ?? link.remote.digest)
  )
    throw new Error(
      'The team requirement content changed; review and adopt its current scope before publishing',
    );
  if (!scopeEvidence && remote.requirement.acceptance.some((item) => typeof item !== 'string'))
    throw new Error(
      'Adopt this team requirement scope so its stable acceptance items are bound to local obligations before publishing.',
    );
  const payload = teamCandidateSaveSchema.parse({
    requestId: input.requestId,
    expectedRevision: remote.requirement.revision,
    candidate: {
      id: input.requestId,
      requirementRevision: remote.requirement.contentRevision,
      sourceRevision: 'task-sha256:' + selected.manifest.capturedInputs.taskDigest,
      artifactRevision:
        'candidate-sha256:' +
        input.candidate.digest +
        (input.composition
          ? ';composition-sha256:' + sha256(canonical(input.composition))
          : ';component:' + input.candidate.component),
      url: input.url,
      summary: input.summary ?? selected.manifest.input.title + ' / ' + selected.component.title,
      ...(scopeEvidence ? { evidence: scopeEvidence.evidence } : {}),
      ...(input.composition ? { composition: input.composition } : {}),
    },
  });
  const context = contextSchema.parse({
    kind: 'team-candidate-publication',
    linkId: link.id,
    linkDigest: link.digest,
    local: {
      workspaceId: workspace.config.name,
      configDigest: sha256(canonical(workspace.config)),
      taskDigest: current.taskDigest,
    },
    localCandidate: input.candidate,
    capturedTaskDigest: selected.manifest.capturedInputs.taskDigest,
    producer: selected.manifest.input.producer,
    teamCandidate: {
      ...payload.candidate,
      digest: sha256(
        canonical({ requirementId: link.requirementId, candidate: payload.candidate }),
      ),
      trust: 'member-supplied-reference',
    },
    urlReference: { url: input.url, access: 'not-checked', loopback: loopbackUrl(input.url) },
  });
  const preview = remoteWritePreview(input, {
    requestId: input.requestId,
    taskId: link.taskId,
    connectionId: link.connectionId,
    connectionDigest: client.record.digest,
    requirementId: link.requirementId,
    operation: 'candidate',
    target: {
      origin: client.record.origin,
      teamId: client.identity.workspace.id,
      memberId: client.identity.member.id,
    },
    payload,
    context,
  });
  client.guard(preview);
  return {
    ...preview,
    taskId: link.taskId,
    candidate: context.teamCandidate,
    requirement: remote.requirement,
    urlReference: context.urlReference,
  };
}
export async function publishTeamCandidate(
  root: string,
  value: unknown,
  expectedPreviewDigest: string,
) {
  hash.parse(expectedPreviewDigest);
  const input = teamCandidatePublicationInputSchema.parse(value);
  let saved: TeamRemoteWrite | null = null;
  try {
    saved = await readTeamRemoteWrite(root, input.requestId);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (saved) {
    parsePublication(saved);
    if (
      saved.previewDigest !== expectedPreviewDigest ||
      canonical(saved.input) !== canonical(input)
    )
      throw new Error('The publication ID already records a different exact candidate');
    return inspectTeamCandidatePublication(root, input.requestId);
  }
  const preview = await previewTeamCandidatePublication(root, input);
  const context = contextSchema.parse(preview.record.context);
  return submitTeamRemoteWrite(root, preview, expectedPreviewDigest, async () => {
    const workspace = await openWorkspace(root);
    const current = await readTask(workspace, preview.taskId);
    if (
      sha256(canonical(workspace.config)) !== context.local.configDigest ||
      current.taskDigest !== context.local.taskDigest ||
      (await readTeamLink(root, input.linkId)).digest !== context.linkDigest
    )
      throw new Error('Local task or link changed after candidate publication reservation');
    const selected = await selectedCandidate(root, preview.taskId, input.candidate);
    const mapped = await publicationEvidence(
      root,
      await readTeamLink(root, input.linkId),
      current.taskDigest,
      selected.manifest.capturedInputs.taskDigest,
      input.verification,
    );
    if (canonical(mapped?.evidence ?? null) !== canonical(context.teamCandidate.evidence ?? null))
      throw new Error('The adopted scope or selected check evidence changed before publication.');
  });
}
export async function inspectTeamCandidatePublication(
  root: string,
  requestId: string,
  expectedTaskId?: string,
) {
  const record = await readTeamRemoteWrite(root, requestId);
  const parsed = parsePublication(record, expectedTaskId);
  const status = await inspectTeamRemoteWrite(root, requestId);
  return {
    ...status,
    context: parsed.context,
    candidate: parsed.context.teamCandidate,
    urlReference: parsed.context.urlReference,
  };
}
export async function listTeamCandidatePublications(root: string, taskId: string) {
  const all = await listTeamRemoteWrites(root);
  const records = [];
  const issues = [...all.issues];
  for (const record of all.records) {
    if (record.operation !== 'candidate' || record.taskId !== taskId) continue;
    try {
      const parsed = parsePublication(record, taskId);
      records.push({
        ...(await readTeamRemoteWriteStatus(root, record.requestId)),
        context: parsed.context,
        candidate: parsed.context.teamCandidate,
        urlReference: parsed.context.urlReference,
      });
    } catch {
      issues.push({
        id: record.requestId,
        message:
          'The local candidate publication mapping is invalid; no remote status was inferred',
      });
    }
  }
  return { records, issues, truncated: all.truncated };
}
/** A local result association is available only from a confirmed exact publication. */
export async function findTeamCandidateMapping(
  root: string,
  taskId: string,
  selection: {
    teamId: string;
    requirementId: string;
    requirementRevision: number;
    candidate: { id: string; digest: string };
  },
) {
  const list = await listTeamCandidatePublications(root, taskId);
  if (list.truncated || list.issues.length)
    return {
      mapping: null,
      issue: 'Local publication metadata is incomplete; no candidate mapping was inferred',
    };
  const matches = list.records.filter(
    (item) =>
      item.state === 'confirmed' &&
      item.record.target.teamId === selection.teamId &&
      item.record.requirementId === selection.requirementId &&
      item.context.teamCandidate.requirementRevision === selection.requirementRevision &&
      item.candidate.id === selection.candidate.id &&
      item.candidate.digest === selection.candidate.digest,
  );
  if (matches.length !== 1)
    return {
      mapping: null,
      issue: matches.length
        ? 'More than one local mapping matches; select the original publication explicitly'
        : 'No confirmed exact local candidate mapping exists for this team feedback',
    };
  const match = matches[0]!;
  await selectedCandidate(root, taskId, match.context.localCandidate);
  return {
    mapping: {
      requestId: match.requestId,
      localCandidate: match.context.localCandidate,
      teamCandidate: match.context.teamCandidate,
    },
    issue: null,
  };
}
