import { z } from 'zod';
import { canonical, sha256, withLock } from './files.js';
import { addFeedback } from './feedback.js';
import { readFeedback } from './feedback-store.js';
import { feedbackContinuation } from './feedback-continuation.js';
import { resolveResultFeedback } from './result-feedback.js';
import { readTask } from './task.js';
import { openWorkspace } from './workspace.js';
import {
  feedbackInputSchema,
  teamCandidatePublicationInputSchema,
  teamCandidateReferenceSchema,
  teamEventObservationSchema,
  teamEventSchema,
  teamFeedbackAdoptionInputSchema,
  teamFeedbackSourceSchema,
  teamRequirementViewSchema,
  teamUuidSchema,
} from './schema.js';
import { readTeamLink } from './team-links.js';
import { teamScopeForPublication } from './team-scope-adoption.js';
import { findTeamCandidateMapping } from './team-candidates.js';
import {
  listTeamLocal,
  openTeamClient,
  optionalTeamLocal,
  rawTeamEvent,
  readTeamLocal,
  writeTeamLocal,
} from './team-client.js';

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const mappingSchema = z.strictObject({
  requestId: teamUuidSchema,
  localCandidate: teamCandidatePublicationInputSchema.shape.candidate,
  teamCandidate: teamCandidateReferenceSchema,
});
const requestSchema = z.strictObject({
  version: z.literal(1),
  kind: z.literal('team-feedback-adoption'),
  id: teamUuidSchema,
  taskId: z.string(),
  connectionId: teamUuidSchema,
  requirementId: z.string(),
  input: teamFeedbackAdoptionInputSchema,
  linkDigest: hash,
  connectionDigest: hash,
  remote: z.strictObject({
    origin: z.string(),
    teamId: teamUuidSchema,
    memberId: z.string(),
    requirement: teamRequirementViewSchema,
    event: teamEventSchema,
    digest: hash,
    observedRevision: z.number().int().positive(),
    observedContentRevision: z.number().int().positive(),
    supersededBy: teamUuidSchema.nullable(),
  }),
  local: z.strictObject({ workspaceId: z.string(), configDigest: hash, taskDigest: hash }),
  feedback: feedbackInputSchema,
  mapping: mappingSchema.nullable(),
  mappingIssue: z.string().nullable(),
  previewDigest: hash,
  createdAt: z.string().datetime(),
});
const completionSchema = z.strictObject({
  version: z.literal(1),
  id: teamUuidSchema,
  requestDigest: hash,
  feedbackId: z.string(),
  reportDigest: hash,
});
type AdoptionRequest = z.infer<typeof requestSchema>;
export type TeamFeedbackAdoption = AdoptionRequest & { digest: string };
const requestPath = (id: string) => `.clinx/team-feedback/${teamUuidSchema.parse(id)}/request.json`;
const completionPath = (id: string) =>
  `.clinx/team-feedback/${teamUuidSchema.parse(id)}/record.json`;

function feedbackText(event: z.infer<typeof teamEventSchema>) {
  if (event.kind === 'feedback')
    return { actual: event.data.text, candidate: event.data.candidate };
  if (
    event.kind === 'decision' &&
    (event.data.kind === 'candidate' || event.data.kind === 'acceptance') &&
    event.data.verdict === 'needs-work'
  )
    return { actual: event.data.reason, candidate: event.data.candidate };
  throw new Error(
    'Only an exact feedback event or a candidate needs-work decision can be adopted as a local problem',
  );
}
function sourceFor(record: Pick<AdoptionRequest, 'remote' | 'requirementId'>) {
  const selected = feedbackText(record.remote.event);
  return teamFeedbackSourceSchema.parse({
    version: 1,
    origin: record.remote.origin,
    teamId: record.remote.teamId,
    requirementId: record.requirementId,
    requirementRevision: record.remote.event.requirementRevision,
    event: { id: record.remote.event.id, digest: record.remote.digest },
    actor: record.remote.event.actor,
    ...(selected.candidate ? { candidate: selected.candidate } : {}),
  });
}
async function readRequest(root: string, id: string): Promise<TeamFeedbackAdoption> {
  const record = await readTeamLocal(root, requestPath(id), requestSchema);
  const { version: _v, kind: _k, createdAt: _c, previewDigest, ...prepared } = record;
  if (
    record.id !== id ||
    record.input.id !== id ||
    record.remote.requirement.id !== record.requirementId ||
    record.remote.event.id !== record.input.event.id ||
    record.remote.digest !== record.input.event.digest ||
    sha256(canonical(record.remote.event)) !== record.remote.digest ||
    record.remote.requirement.contentRevision !== record.remote.event.requirementRevision ||
    sha256(canonical(prepared)) !== previewDigest ||
    canonical(record.feedback.teamSource) !== canonical(sourceFor(record))
  )
    throw new Error(
      'The adoption source, author, event bytes or local report differs from the reviewed original',
    );
  if (record.mapping) {
    const origin = record.feedback.resultContext?.origin;
    if (
      !origin ||
      origin.kind !== 'candidate' ||
      canonical(origin) !== canonical({ kind: 'candidate', ...record.mapping.localCandidate }) ||
      canonical(sourceFor(record).candidate) !==
        canonical({
          id: record.mapping.teamCandidate.id,
          digest: record.mapping.teamCandidate.digest,
        })
    )
      throw new Error(
        'The local feedback result context differs from its exact team candidate mapping',
      );
  } else if (record.feedback.resultContext)
    throw new Error('Local result context requires an exact saved publication mapping');
  return { ...record, digest: sha256(canonical(record)) };
}
async function currentFeedback(root: string, record: AdoptionRequest) {
  try {
    const feedback = await readFeedback(root, record.taskId, record.feedback.id);
    if (canonical(feedback.report) !== canonical(record.feedback))
      throw new Error('This fixed feedback ID already has different source or report content');
    if (feedback.events[0]?.capturedInputs.taskDigest !== record.local.taskDigest)
      throw new Error(
        'The saved feedback was captured for a different reviewed local task binding',
      );
    return feedback;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
export async function previewTeamFeedbackAdoption(root: string, value: unknown) {
  const input = teamFeedbackAdoptionInputSchema.parse(value);
  const link = await readTeamLink(root, input.linkId);
  if (link.state !== 'saved')
    throw new Error('Complete this local task association before adopting team feedback');
  const workspace = await openWorkspace(root);
  const current = await readTask(workspace, link.taskId);
  const client = await openTeamClient(root, link.connectionId);
  if (
    client.record.digest !== link.connectionDigest ||
    client.identity.workspace.id !== link.remote.teamId ||
    client.identity.member.id !== link.remote.memberId
  )
    throw new Error(
      'This adoption requires the saved member connection of the selected local link',
    );
  const observed = teamEventObservationSchema.parse(
    await client.get(`/api/team/requirements/${link.requirementId}/events/${input.event.id}`),
  );
  const event = rawTeamEvent(observed.event);
  if (
    observed.requirementId !== link.requirementId ||
    event.id !== input.event.id ||
    observed.digest !== input.event.digest ||
    sha256(canonical(event)) !== input.event.digest
  )
    throw new Error('The selected remote feedback event or its original digest differs');
  const adopted =
    event.requirementRevision === link.remote.requirement.contentRevision
      ? null
      : await teamScopeForPublication(root, link, false);
  const source = adopted?.source ?? link.remote.requirement;
  if (event.requirementRevision !== source.contentRevision)
    throw new Error(
      'This feedback belongs to a different team scope; review and adopt that exact requirement version before handling it locally.',
    );
  const selected = feedbackText(event);
  const resolved = selected.candidate
    ? await findTeamCandidateMapping(root, link.taskId, {
        teamId: client.identity.workspace.id,
        requirementId: link.requirementId,
        requirementRevision: event.requirementRevision,
        candidate: selected.candidate,
      })
    : {
        mapping: null,
        issue: 'This feedback did not select a team candidate; it remains ordinary task feedback',
      };
  const remote = {
    origin: client.record.origin,
    teamId: client.identity.workspace.id,
    memberId: client.identity.member.id,
    requirement: source,
    event,
    digest: observed.digest,
    observedRevision: observed.revision,
    observedContentRevision: observed.contentRevision,
    supersededBy: observed.event.supersededBy,
  };
  const teamSource = sourceFor({ remote, requirementId: link.requirementId });
  const feedbackId =
    'team-' +
    sha256(
      canonical({
        teamId: remote.teamId,
        requirementId: link.requirementId,
        event: input.event,
        taskId: link.taskId,
      }),
    ).slice(0, 64);
  const expected = `Review against the pinned team requirement ${link.requirementId}, content revision ${event.requirementRevision}. Its complete acceptance text is retained in the local source snapshot; this report does not establish that any behavior was verified.`;
  const reporter = `Team member ${event.actor.name} (${event.actor.id}); attributed by the team service, report not attested`;
  let report;
  if (resolved.mapping) {
    const result = await resolveResultFeedback(root, link.taskId, {
      id: feedbackId,
      reportedAt: event.createdAt,
      actual: selected.actual,
      expected,
      locale: 'en',
      origin: { kind: 'candidate', ...resolved.mapping.localCandidate },
    });
    report = feedbackInputSchema.parse({ ...result.report, reporter, teamSource });
  } else {
    report = feedbackInputSchema.parse({
      id: feedbackId,
      title: Array.from(selected.actual.trim().split('\n')[0]!).slice(0, 120).join(''),
      reportedAt: event.createdAt,
      reporter,
      target: {
        identity: selected.candidate
          ? `Shared candidate ${selected.candidate.id}`
          : `Shared requirement ${link.requirementId}`,
        revision: selected.candidate?.digest ?? `team-content:${event.requirementRevision}`,
        environment:
          'A member report from shared records; no local runtime observation has been inferred.',
      },
      observedTaskDigest: null,
      expected,
      actual: selected.actual,
      steps: [
        `Source inspection guide, not a confirmed reproduction: read team event ${event.id} with digest ${observed.digest}.`,
      ],
      references: [],
      teamSource,
    });
  }
  const record = {
    id: input.id,
    taskId: link.taskId,
    connectionId: link.connectionId,
    requirementId: link.requirementId,
    input,
    linkDigest: link.digest,
    connectionDigest: client.record.digest,
    remote,
    local: {
      workspaceId: workspace.config.name,
      configDigest: sha256(canonical(workspace.config)),
      taskDigest: current.taskDigest,
    },
    feedback: report,
    mapping: resolved.mapping,
    mappingIssue: resolved.issue,
  };
  client.guard(record);
  return {
    input,
    digest: sha256(canonical(record)),
    record,
    taskId: link.taskId,
    feedback: report,
    executed: false as const,
  };
}
async function continueFeedback(
  root: string,
  record: AdoptionRequest,
  feedback: NonNullable<Awaited<ReturnType<typeof currentFeedback>>>,
) {
  return feedbackContinuation(root, record.taskId, feedback, record.input.locale);
}
async function localStatus(
  root: string,
  id: string,
  expectedTaskId?: string,
  withContinuation = false,
) {
  const record = await readRequest(root, id);
  if (expectedTaskId !== undefined && record.taskId !== expectedTaskId)
    throw new Error('This feedback adoption belongs to another local task');
  const completion = await optionalTeamLocal(root, completionPath(id), completionSchema);
  if (
    completion &&
    (completion.id !== id ||
      completion.requestDigest !== record.digest ||
      completion.feedbackId !== record.feedback.id ||
      completion.reportDigest !== sha256(canonical(record.feedback)))
  )
    throw new Error('The feedback adoption completion differs from its original report');
  const feedback = await currentFeedback(root, record);
  if (completion && !feedback)
    throw new Error(
      'The saved local feedback is missing; the adoption was not treated as complete',
    );
  const selection = feedback
    ? { sequence: feedback.latest.sequence, digest: feedback.digest }
    : null;
  const nextAction =
    feedback && withContinuation ? await continueFeedback(root, record, feedback) : null;
  const responseAction =
    feedback &&
    record.remote.observedContentRevision === record.remote.event.requirementRevision &&
    record.remote.supersededBy === null
      ? {
          connectionId: record.connectionId,
          requirementId: record.requirementId,
          operation: 'feedback-handling' as const,
          data: {
            feedback: record.input.event,
            state: 'received' as const,
            summary: `Adopted into local task ${record.taskId} as feedback ${record.feedback.id}. This acknowledges receipt without claiming completion.`,
          },
        }
      : null;
  return {
    state: feedback ? ('saved' as const) : ('pending' as const),
    id,
    taskId: record.taskId,
    record,
    feedback,
    selection,
    nextAction,
    responseAction,
    executed: false as const,
  };
}
export async function inspectTeamFeedbackAdoption(
  root: string,
  id: string,
  expectedTaskId?: string,
) {
  return localStatus(root, id, expectedTaskId, true);
}
export async function listTeamFeedbackAdoptions(root: string, taskId: string) {
  const all = await listTeamLocal(root, '.clinx/team-feedback', (id) => readRequest(root, id));
  const records = [];
  const issues = [...all.issues];
  for (const item of all.records) {
    if (item.taskId !== taskId) continue;
    try {
      records.push(await localStatus(root, item.id, taskId));
    } catch {
      issues.push({
        id: item.id,
        message: 'The local adoption or feedback archive is invalid; no saved state was inferred',
      });
    }
  }
  return { records, issues, truncated: all.truncated };
}
async function completeAdoption(root: string, record: TeamFeedbackAdoption) {
  if (!(await currentFeedback(root, record))) {
    const workspace = await openWorkspace(root);
    if (
      sha256(canonical(workspace.config)) !== record.local.configDigest ||
      (await readTask(workspace, record.taskId)).taskDigest !== record.local.taskDigest
    )
      throw new Error('Local task inputs changed before feedback adoption completed');
    if ((await readTeamLink(root, record.input.linkId)).digest !== record.linkDigest)
      throw new Error('The selected local link changed before adoption completed');
    if (record.mapping) {
      const exact = await findTeamCandidateMapping(root, record.taskId, {
        teamId: record.remote.teamId,
        requirementId: record.requirementId,
        requirementRevision: record.remote.event.requirementRevision,
        candidate: {
          id: record.mapping.teamCandidate.id,
          digest: record.mapping.teamCandidate.digest,
        },
      });
      if (canonical(exact.mapping) !== canonical(record.mapping))
        throw new Error('The original candidate publication mapping is no longer exact');
    }
    await addFeedback(root, record.taskId, record.feedback, {
      expectedTaskDigest: record.local.taskDigest,
      expectedConfigDigest: record.local.configDigest,
    });
  }
  await withLock(root, async () => {
    if (!(await currentFeedback(root, record)))
      throw new Error('Local feedback is not confirmed after adoption');
    const completion = {
      version: 1,
      id: record.id,
      requestDigest: record.digest,
      feedbackId: record.feedback.id,
      reportDigest: sha256(canonical(record.feedback)),
    };
    const existing = await optionalTeamLocal(root, completionPath(record.id), completionSchema);
    if (existing) {
      if (canonical(existing) !== canonical(completion))
        throw new Error('The adoption ID already has a different completion');
      return;
    }
    await writeTeamLocal(root, completionPath(record.id), completion);
  });
}
export async function adoptTeamFeedback(
  root: string,
  value: unknown,
  expectedPreviewDigest: string,
) {
  hash.parse(expectedPreviewDigest);
  const input = teamFeedbackAdoptionInputSchema.parse(value);
  const existing = await optionalTeamLocal(root, requestPath(input.id), requestSchema);
  if (existing) {
    const record = await readRequest(root, input.id);
    if (
      record.previewDigest !== expectedPreviewDigest ||
      canonical(record.input) !== canonical(input)
    )
      throw new Error('This adoption ID already records a different reviewed event');
    await completeAdoption(root, record);
    return { ...(await inspectTeamFeedbackAdoption(root, input.id)), alreadyRecorded: true };
  }
  const preview = await previewTeamFeedbackAdoption(root, input);
  if (preview.digest !== expectedPreviewDigest)
    throw new Error(
      'The selected remote event or its local candidate mapping changed since preview',
    );
  await withLock(root, async () => {
    const workspace = await openWorkspace(root);
    if (
      sha256(canonical(workspace.config)) !== preview.record.local.configDigest ||
      (await readTask(workspace, preview.taskId)).taskDigest !== preview.record.local.taskDigest
    )
      throw new Error('Local task changed before feedback adoption reservation');
    const concurrent = await optionalTeamLocal(root, requestPath(input.id), requestSchema);
    if (concurrent) {
      if (concurrent.previewDigest !== expectedPreviewDigest)
        throw new Error('Another feedback adoption already uses this ID');
      return;
    }
    await writeTeamLocal(
      root,
      requestPath(input.id),
      requestSchema.parse({
        version: 1,
        kind: 'team-feedback-adoption',
        ...preview.record,
        previewDigest: preview.digest,
        createdAt: new Date().toISOString(),
      }),
    );
  });
  await completeAdoption(root, await readRequest(root, input.id));
  return { ...(await inspectTeamFeedbackAdoption(root, input.id)), alreadyRecorded: false };
}

/** Explicit recovery uses the reserved source/report; it never sends a team mutation. */
export async function resumeTeamFeedbackAdoption(
  root: string,
  id: string,
  expectedDigest: string,
  expectedTaskId?: string,
) {
  hash.parse(expectedDigest);
  const record = await readRequest(root, id);
  if (
    record.digest !== expectedDigest ||
    (expectedTaskId !== undefined && record.taskId !== expectedTaskId)
  )
    throw new Error('The selected original adoption or its task scope differs');
  const existed = Boolean(await currentFeedback(root, record));
  await completeAdoption(root, record);
  return {
    ...(await inspectTeamFeedbackAdoption(root, id, expectedTaskId)),
    alreadyRecorded: existed,
  };
}
