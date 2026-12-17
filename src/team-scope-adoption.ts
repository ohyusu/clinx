import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { boundedPath, canonical, readJson, sha256, withLock } from './files.js';
import { openWorkspace } from './workspace.js';
import {
  readTask,
  readTeamScopeRevision,
  reviseTask,
  taskPath,
  teamScopeAdoptionTask,
} from './task.js';
import {
  teamAcceptanceItems,
  teamRequirementViewSchema,
  teamScopeAdoptionInputSchema,
  teamScopeAdoptionSchema,
  teamUuidSchema,
  validateTask,
  type TeamScopeAdoption,
} from './schema.js';
import { readTeamLink, type TeamLink } from './team-links.js';
import {
  openTeamClient,
  optionalTeamLocal,
  readTeamLocal,
  teamRequirementContentDigest,
  writeTeamLocal,
} from './team-client.js';

const previewInput = z.strictObject({ linkId: teamUuidSchema });
const requestPath = (id: string) =>
  '.clinx/team-scope/' + teamUuidSchema.parse(id) + '/request.json';
const outcomePath = (id: string) =>
  '.clinx/team-scope/' + teamUuidSchema.parse(id) + '/outcome.json';
const outcomeSchema = z.strictObject({
  version: z.literal(1),
  id: teamUuidSchema,
  taskId: z.string(),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  state: z.literal('rejected'),
  issue: z.string().max(4096),
  createdAt: z.string().datetime(),
});
export class TeamScopeNotRecordedError extends Error {
  readonly notRecorded = true;
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sourceKey = (value: { teamId: string; requirementId: string }) =>
  value.teamId + '/' + value.requirementId;
type PreparedInput = z.infer<typeof teamScopeAdoptionInputSchema>;

async function prepare(
  root: string,
  taskId: string,
  selected: Pick<PreparedInput, 'id' | 'submission' | 'linkId'>,
  expected?: PreparedInput,
) {
  const link = await readTeamLink(root, selected.linkId);
  if (link.state !== 'saved' || link.taskId !== taskId)
    throw new Error('Select a completed association for this local task before adopting scope.');
  const workspace = await openWorkspace(root);
  const original: unknown = await readJson(
    await boundedPath(root, taskPath(taskId) + '/contract.json'),
  );
  const previous = validateTask(original, workspace.config);
  if (previous.id !== taskId) throw new Error('Task identity differs from its directory.');
  const client = await openTeamClient(root, link.connectionId);
  if (
    client.record.digest !== link.connectionDigest ||
    client.identity.workspace.id !== link.remote.teamId ||
    client.identity.member.id !== link.remote.memberId ||
    !['maintainer', 'contributor'].includes(client.identity.member.role)
  )
    throw new Error('This scope adoption requires the original active contributor connection.');
  const remote = z
    .strictObject({ requirement: teamRequirementViewSchema, events: z.unknown() })
    .parse(await client.get('/api/team/requirements/' + link.requirementId)).requirement;
  if (remote.id !== link.requirementId)
    throw new Error('The observed team requirement identity differs.');
  const input = teamScopeAdoptionInputSchema.parse({
    ...selected,
    expectedConfigDigest: sha256(canonical(workspace.config)),
    expectedContractDigest: sha256(canonical(original)),
    expectedRequirementDigest: teamRequirementContentDigest(remote),
  });
  if (expected && canonical(expected) !== canonical(input))
    throw new Error(
      'Team content or local declarations changed; inspect the changes again before adopting.',
    );
  const key = { teamId: client.identity.workspace.id, requirementId: link.requirementId };
  const prior = previous.teamScopes?.find((item) => sourceKey(item) === sourceKey(key));
  let priorSource = link.remote.requirement;
  if (prior) {
    const recorded = await readTeamScopeRevision(root, taskId, prior.adoption.revision);
    if (!['saved', 'changed'].includes(recorded.state) || !recorded.record)
      throw new Error(
        'The previous team scope adoption is unconfirmed; inspect its original record.',
      );
    priorSource = recorded.record.teamScopeAdoption.payload.source;
  }
  const items = teamAcceptanceItems(remote);
  const old = new Map((prior?.acceptance ?? []).map((item) => [item.id, item]));
  const priorIds = new Set((prior?.acceptance ?? []).map((item) => item.obligationId));
  const existing = new Map((previous.obligations ?? []).map((item) => [item.id, item]));
  const conflicts: string[] = [];
  const defaultClaim = previous.defaultClaim ?? 'delivery';
  const criteria: Array<{
    id: string;
    text: string;
    obligationId: string;
    change: 'added' | 'changed' | 'unchanged' | 'removed';
    beforeText: string | null;
    verification: 'checks' | 'manual';
    checkIds: string[];
  }> = [];
  const mapped = items.map((item) => {
    const before = old.get(item.id);
    const obligationId =
      before?.obligationId ?? 'team-' + sha256(sourceKey(key) + '\0' + item.id).slice(0, 40);
    const local = existing.get(obligationId);
    if (!before && local)
      conflicts.push('A local obligation already uses the reserved identity for: ' + item.text);
    if (before && (!local || local.description !== before.text))
      conflicts.push(
        'The locally edited acceptance requirement must be reconciled before replacing: ' +
          before.text,
      );
    const unchanged = !!before && before.text === item.text;
    const obligation =
      unchanged && local
        ? local
        : {
            id: obligationId,
            description: item.text,
            claims: local?.claims ?? [defaultClaim],
            external: 'Confirm a check or a scoped human review for this acceptance requirement.',
          };
    criteria.push({
      ...item,
      obligationId,
      change: before ? (unchanged ? 'unchanged' : 'changed') : 'added',
      beforeText: before?.text ?? null,
      verification: 'checks' in obligation ? 'checks' : 'manual',
      checkIds: 'checks' in obligation ? obligation.checks : [],
    });
    return { item: { ...item, obligationId }, obligation };
  });
  const retainedItemIds = new Set(items.map((item) => item.id));
  const removed = (prior?.acceptance ?? []).filter((item) => !retainedItemIds.has(item.id));
  for (const item of removed) {
    const local = existing.get(item.obligationId);
    if (!local || local.description !== item.text)
      conflicts.push('A removed team item has local edits; reconcile it explicitly: ' + item.text);
    criteria.push({
      ...item,
      change: 'removed',
      beforeText: item.text,
      verification: local && 'checks' in local ? 'checks' : 'manual',
      checkIds: local && 'checks' in local ? local.checks : [],
    });
  }
  const newIds = new Set(mapped.map((item) => item.obligation.id));
  const obligations = [
    ...(previous.obligations ?? []).filter(
      (item) => !priorIds.has(item.id) && !newIds.has(item.id),
    ),
    ...mapped.map((item) => item.obligation),
  ];
  const usedClaims = new Set(obligations.flatMap((item) => item.claims));
  const claims = [...new Set([...(previous.claims ?? []), defaultClaim])].filter((claim) =>
    usedClaims.has(claim),
  );
  const scope = [...previous.scope];
  const oldScope = prior?.scopeText ?? (link.mode === 'create' ? priorSource.outcome : null);
  if (oldScope !== null) {
    const positions = scope.flatMap((text, index) => (text === oldScope ? [index] : []));
    if (positions.length !== 1)
      conflicts.push(
        'The locally edited task scope must be reconciled before applying the team change.',
      );
    else scope[positions[0]!] = remote.outcome;
  } else if (!scope.includes(remote.outcome)) scope.push(remote.outcome);
  const removedIds = new Set(removed.map((item) => item.obligationId));
  const scenarios = (previous.scenarios ?? []).map((scenario) => ({
    ...scenario,
    obligations: scenario.obligations.filter((id) => !removedIds.has(id)),
  }));
  const adopted: TeamScopeAdoption['adopted'] = {
    agreement: {
      title: previous.title === priorSource.title ? remote.title : previous.title,
      outcome: previous.outcome === priorSource.outcome ? remote.outcome : previous.outcome,
      scope,
      invariants: previous.invariants,
      nonGoals: previous.nonGoals,
    },
    ...(obligations.length
      ? {
          verification: {
            defaultClaim: claims.includes(defaultClaim) ? defaultClaim : claims[0]!,
            claims,
            obligations,
          },
        }
      : {}),
    scenarios,
  };
  const binding = {
    linkId: link.id,
    ...key,
    contentRevision: remote.contentRevision,
    contentDigest: input.expectedRequirementDigest,
    scopeText: remote.outcome,
    acceptance: mapped.map((item) => item.item),
  };
  const connection = {
    id: link.connectionId,
    digest: client.record.digest,
    linkDigest: link.digest,
    teamId: key.teamId,
    memberId: client.identity.member.id,
  };
  // Event timestamps and unrelated member discussion do not change scope consent.
  const digest = sha256(canonical({ taskId, input, binding, connection, adopted }));
  const payload = teamScopeAdoptionSchema.parse({
    version: 1,
    kind: 'clinx-team-scope-adoption',
    taskId,
    input,
    requestDigest: sha256(canonical(input)),
    previewDigest: digest,
    source: remote,
    binding,
    connection,
    adopted,
  });
  const candidate = conflicts.length
    ? null
    : validateTask(teamScopeAdoptionTask(previous, payload), workspace.config);
  client.guard(payload);
  const changes = (
    ['title', 'outcome', 'scope', 'claims', 'defaultClaim', 'obligations', 'scenarios'] as const
  )
    .filter(
      (field) =>
        candidate && canonical(previous[field] ?? null) !== canonical(candidate[field] ?? null),
    )
    .map((field) => ({
      field,
      before: previous[field] ?? null,
      after: candidate?.[field] ?? null,
    }));
  return {
    input,
    digest,
    payload,
    candidate,
    workspace,
    previous,
    criteria,
    conflicts,
    changes,
    alreadyCurrent:
      !!prior &&
      prior.linkId === link.id &&
      prior.contentDigest === binding.contentDigest &&
      !conflicts.length,
  };
}

export async function previewTeamScopeAdoption(root: string, taskId: string, value: unknown) {
  const { linkId } = previewInput.parse(value);
  const id = randomUUID();
  const selected = {
    id,
    submission: new Date().toISOString().replace(/[:.]/g, '-') + '-' + id,
    linkId,
  };
  const prepared = await prepare(root, taskId, selected);
  return {
    taskId,
    input: prepared.input,
    digest: prepared.digest,
    requirement: prepared.payload.source,
    criteria: prepared.criteria,
    changes: prepared.changes,
    conflicts: prepared.conflicts,
    canApply: !prepared.conflicts.length && !prepared.alreadyCurrent,
    alreadyCurrent: prepared.alreadyCurrent,
    preserved: {
      sources: prepared.previous.sources ?? null,
      authority: prepared.previous.authority,
      mode: prepared.previous.mode,
      intake: prepared.previous.intake ?? null,
      context: prepared.previous.context,
    },
    executed: false as const,
  };
}

async function savedRequest(root: string, taskId: string, id: string) {
  const record = await readTeamLocal(root, requestPath(id), teamScopeAdoptionSchema);
  if (
    record.input.id !== id ||
    record.taskId !== taskId ||
    record.requestDigest !== sha256(canonical(record.input))
  )
    throw new Error('This scope submission belongs to different original input or local work.');
  return record;
}

export async function inspectTeamScopeAdoption(root: string, taskId: string, id: string) {
  teamUuidSchema.parse(id);
  const maybe = await optionalTeamLocal(root, requestPath(id), teamScopeAdoptionSchema);
  if (!maybe)
    return {
      state: 'absent' as const,
      id,
      taskId,
      recorded: false,
      applied: false,
      canStartNewPreview: true,
      issue:
        'No reservation was observed by this read; an original request may still be preparing. Do not replay it.',
      executed: false as const,
    };
  const record = await savedRequest(root, taskId, id);
  const observed = await readTeamScopeRevision(root, taskId, record.input.submission);
  if (observed.record && canonical(observed.record.teamScopeAdoption.payload) !== canonical(record))
    throw new Error('Scope submission differs from its task revision archive.');
  const outcome = await optionalTeamLocal(root, outcomePath(id), outcomeSchema);
  if (
    outcome &&
    (outcome.id !== id ||
      outcome.taskId !== taskId ||
      outcome.requestDigest !== sha256(canonical(record)) ||
      observed.state !== 'absent')
  )
    throw new Error('The scope submission outcome conflicts with its exact task revision.');
  const state =
    observed.state === 'absent'
      ? outcome
        ? ('rejected' as const)
        : ('unknown' as const)
      : observed.state;
  return {
    state,
    id,
    taskId,
    linkId: record.input.linkId,
    recorded: true,
    applied: state === 'saved' || state === 'changed',
    canStartNewPreview: state === 'rejected',
    canAbandon: observed.state === 'absent' && !outcome,
    digest: sha256(canonical(record)),
    requirement: record.source,
    binding: record.binding,
    issue:
      outcome?.issue ??
      observed.issue ??
      (state === 'unknown'
        ? 'The scope request is reserved, but its contract commit is unconfirmed. Inspect this exact request without replaying it.'
        : null),
    executed: false as const,
  };
}

/** Read only sources selected by the current contract, not an inferred remote latest version. */
export async function listTeamScopeAdoptions(root: string, taskId: string, linkId?: string) {
  if (linkId !== undefined) {
    const link = await readTeamLink(root, teamUuidSchema.parse(linkId));
    if (link.taskId !== taskId) throw new Error('The association belongs to different local work.');
  }
  const current = await readTask(await openWorkspace(root), taskId);
  const items: Array<Awaited<ReturnType<typeof inspectTeamScopeAdoption>>> = [];
  const issues: Array<{ linkId: string; error: string }> = [];
  for (const scope of current.task.teamScopes ?? []) {
    if (linkId !== undefined && scope.linkId !== linkId) continue;
    try {
      const observed = await readTeamScopeRevision(root, taskId, scope.adoption.revision);
      if (!observed.record || !['saved', 'changed'].includes(observed.state))
        throw new Error(observed.issue ?? 'The selected scope adoption is unconfirmed.');
      const selected = await inspectTeamScopeAdoption(
        root,
        taskId,
        observed.record.teamScopeAdoption.payload.input.id,
      );
      if (!selected.applied)
        throw new Error(selected.issue ?? 'The selected scope is not applied.');
      items.push(selected);
    } catch (error) {
      issues.push({ linkId: scope.linkId, error: message(error) });
    }
  }
  return { taskId, items, issues, executed: false as const };
}

/** Explicitly finish an abandoned reservation only when the write lock proves
 * that no stage, archive or selected contract pointer exists. This never applies it. */
export async function abandonTeamScopeAdoption(
  root: string,
  taskId: string,
  id: string,
  expectedDigest: string,
) {
  z.string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(expectedDigest);
  await withLock(root, async () => {
    const record = await savedRequest(root, taskId, id);
    if (sha256(canonical(record)) !== expectedDigest)
      throw new Error('The selected scope reservation differs from the original request.');
    const observed = await readTeamScopeRevision(root, taskId, record.input.submission);
    if (observed.state !== 'absent') return;
    const prior = await optionalTeamLocal(root, outcomePath(id), outcomeSchema);
    if (!prior)
      await writeTeamLocal(root, outcomePath(id), {
        version: 1,
        id,
        taskId,
        requestDigest: expectedDigest,
        state: 'rejected',
        issue:
          'This unapplied reservation was explicitly ended. Review current scope in a new preview before another adoption.',
        createdAt: new Date().toISOString(),
      });
  });
  return inspectTeamScopeAdoption(root, taskId, id);
}

export async function saveTeamScopeAdoption(
  root: string,
  taskId: string,
  value: unknown,
  expectedPreviewDigest: string,
) {
  const input = teamScopeAdoptionInputSchema.parse(value);
  z.string()
    .regex(/^[a-f0-9]{64}$/)
    .parse(expectedPreviewDigest);
  const prior = await optionalTeamLocal(root, requestPath(input.id), teamScopeAdoptionSchema);
  if (prior) {
    if (
      canonical(prior.input) !== canonical(input) ||
      prior.previewDigest !== expectedPreviewDigest
    )
      throw new Error('This scope submission ID already belongs to a different reviewed request.');
    return inspectTeamScopeAdoption(root, taskId, input.id);
  }
  const prepared = await prepare(root, taskId, input, input).catch((error: unknown) => {
    throw new TeamScopeNotRecordedError(message(error));
  });
  if (prepared.digest !== expectedPreviewDigest)
    throw new TeamScopeNotRecordedError(
      'The scope preview changed; inspect it again before adopting.',
    );
  if (prepared.conflicts.length) throw new TeamScopeNotRecordedError(prepared.conflicts.join('\n'));
  if (prepared.alreadyCurrent)
    throw new TeamScopeNotRecordedError(
      'The current team scope is already adopted; continue the existing local work.',
    );
  if (!prepared.candidate)
    throw new TeamScopeNotRecordedError('The scope change cannot be applied.');
  let reserved = false,
    writeStarted = false,
    observedExisting = false;
  try {
    await withLock(root, async () => {
      const existing = await optionalTeamLocal(
        root,
        requestPath(input.id),
        teamScopeAdoptionSchema,
      );
      if (existing) {
        observedExisting = true;
        if (
          canonical(existing.input) !== canonical(input) ||
          existing.previewDigest !== expectedPreviewDigest
        )
          throw new Error('Another reviewed submission already uses this identity.');
        return;
      }
      const workspace = await openWorkspace(root);
      const original = await readJson(await boundedPath(root, taskPath(taskId) + '/contract.json'));
      if (
        sha256(canonical(workspace.config)) !== input.expectedConfigDigest ||
        sha256(canonical(original)) !== input.expectedContractDigest
      )
        throw new Error('Local declarations changed before adoption reservation.');
      writeStarted = true;
      await writeTeamLocal(root, requestPath(input.id), prepared.payload);
      reserved = true;
    });
  } catch (error) {
    if (!writeStarted && !observedExisting) throw new TeamScopeNotRecordedError(message(error));
    throw error;
  }
  if (!reserved) return inspectTeamScopeAdoption(root, taskId, input.id);
  try {
    await reviseTask(
      prepared.workspace,
      taskId,
      prepared.candidate,
      'Adopt the reviewed team requirement scope.',
      {
        expectedConfigDigest: input.expectedConfigDigest,
        expectedContractDigest: input.expectedContractDigest,
        teamScopeAdoption: prepared.payload,
        preCommitGuard: async () => {
          if (await optionalTeamLocal(root, outcomePath(input.id), outcomeSchema))
            throw new Error(
              'This scope reservation was ended before commit; it will not be applied.',
            );
          const fresh = await prepare(root, taskId, input, input);
          if (fresh.digest !== prepared.digest || fresh.conflicts.length)
            throw new Error('The team source or local mapping changed before adoption committed.');
          if (canonical(await savedRequest(root, taskId, input.id)) !== canonical(prepared.payload))
            throw new Error('The reserved scope adoption changed before commit.');
        },
      },
    );
  } catch (error) {
    // Only the reserved writer reaches here, after reviseTask has settled. A
    // locked absence check proves no archive/stage/selected pointer exists.
    // Retain the failed request; a new preview gets a new identity.
    await withLock(root, async () => {
      const observed = await readTeamScopeRevision(root, taskId, input.submission);
      if (observed.state === 'absent') {
        const prior = await optionalTeamLocal(root, outcomePath(input.id), outcomeSchema);
        if (!prior)
          await writeTeamLocal(root, outcomePath(input.id), {
            version: 1,
            id: input.id,
            taskId,
            requestDigest: sha256(canonical(prepared.payload)),
            state: 'rejected',
            issue: message(error).slice(0, 4096),
            createdAt: new Date().toISOString(),
          });
      }
    });
    const observed = await inspectTeamScopeAdoption(root, taskId, input.id);
    if (observed.applied) return observed;
    return { ...observed, issue: observed.issue ?? message(error) };
  }
  return inspectTeamScopeAdoption(root, taskId, input.id);
}

/** One selected local source binding, never a newer remote requirement guessed
 * from a link snapshot or candidate filename. */
export async function teamScopeForPublication(
  root: string,
  link: TeamLink,
  validateObligations = true,
) {
  const workspace = await openWorkspace(root);
  const current = await readTask(workspace, link.taskId);
  const scope = current.task.teamScopes?.find(
    (item) => item.teamId === link.remote.teamId && item.requirementId === link.requirementId,
  );
  if (!scope) return null;
  if (scope.linkId !== link.id)
    throw new Error(
      'This task selected a different team association; use its adopted association or review this association explicitly.',
    );
  const observed = await readTeamScopeRevision(root, link.taskId, scope.adoption.revision);
  if (!['saved', 'changed'].includes(observed.state) || !observed.record)
    throw new Error('The selected team scope has no confirmed local adoption.');
  const payload = observed.record.teamScopeAdoption.payload;
  if (
    payload.binding.linkId !== scope.linkId ||
    payload.connection.id !== link.connectionId ||
    payload.connection.linkDigest !== link.digest ||
    canonical({ ...payload.binding, adoption: scope.adoption }) !== canonical(scope)
  )
    throw new Error('The team scope mapping differs from its adopted original.');
  for (const item of validateObligations ? scope.acceptance : []) {
    const obligation = current.task.obligations?.find((entry) => entry.id === item.obligationId);
    if (!obligation || obligation.description !== item.text)
      throw new Error(
        'The local acceptance mapping changed; reconcile it before publishing this result.',
      );
  }
  return { scope, source: payload.source, task: current.task, taskDigest: current.taskDigest };
}
