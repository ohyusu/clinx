import { z } from 'zod';
import { Command, Goal, Id } from './schema.js';
import { digest, ensure } from './identity.js';
import type { Workspace } from './task.js';
import { TeamClient } from './remote.js';

export const Share = z.strictObject({
  from: Id,
  work: Id,
  destination: Id,
  origin: z.string().max(2000),
  requestId: Id,
  label: z.string().trim().min(1).max(240),
  summary: z.string().trim().min(1).max(4000),
  preview: z.string().optional(),
  goal: Goal,
});

/** The approved message has no automatic source-side text, paths, previews or observations. */
export async function share(api: Workspace, raw: unknown, approval?: string, token?: string) {
  const plan = Share.parse(raw);
  ensure(
    api.personal && plan.goal.independent,
    'SCOPE',
    'Choose a personal source and an independent team review',
  );
  const client = new TeamClient(plan.origin, plan.destination, token);
  const scoped = await api.result(plan.from);
  ensure(
    !scoped.work.archived && !scoped.work.pending && scoped.content,
    'STATE',
    'Finish local operations and choose a current delivery',
  );
  const command = Command.parse({
    type: 'open',
    requestId: plan.requestId,
    expected: 0,
    work: plan.work,
    goal: plan.goal,
    content: {
      label: plan.label,
      summary: plan.summary,
      ...(plan.preview ? { preview: plan.preview } : {}),
      components: scoped.content.components,
      configuration: scoped.content.configuration,
    },
  });
  const payload = { origin: plan.origin, project: plan.destination, command };
  const source = {
    project: api.project,
    work: plan.from,
    sequence: scoped.work.seq,
    candidate: scoped.work.candidate,
  };
  const required = digest({ payload, source });
  if (!approval)
    return {
      source,
      send: payload,
      digest: required,
      openLocalFeedback: scoped.issues.filter((i) => !i.resolved).length,
      excluded: [
        'private goal',
        'original summary and preview',
        'local files',
        'feedback',
        'evidence and decisions',
        'skills',
        'host history',
      ],
    };
  ensure(
    required === approval,
    'STALE',
    'The source, destination or proposed data changed. Review the payload again.',
    409,
  );
  ensure(token, 'UNAVAILABLE', 'Set CLINX_TOKEN for this destination', 403);
  const actor = await client.me();
  ensure(
    actor.actor === plan.goal.executor && actor.roles.includes('contributor'),
    'ASSIGNMENT',
    'The target contributor must publish their own delivery',
    403,
  );
  return client.apply(command);
}
