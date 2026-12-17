import { teamAcceptanceItems } from './schema.js';
import type { NormalizedTeamWorkQuery, TeamWorkView } from './schema.js';

export const TEAM_WORK_SCAN_LIMIT = 200;
export const TEAM_LINKED_WORK_SCAN_LIMIT = 50;

/** These filters describe current collaboration records, never live execution. */
export function matchesTeamWork(
  row: TeamWorkView,
  query: Pick<NormalizedTeamWorkQuery, 'q' | 'view'>,
  actorId: string,
): boolean {
  const { owner, pendingHandoff } = row.responsibility;
  const inView =
    query.view === 'all' ||
    (query.view === 'mine' && (owner?.id === actorId || pendingHandoff?.to.id === actorId)) ||
    (query.view === 'created' && row.createdBy.id === actorId) ||
    (query.view === 'unclaimed' && owner === null) ||
    (query.view === 'review' && row.summary.pendingCandidateCount > 0) ||
    (query.view === 'feedback' && row.summary.openFeedbackCount > 0);
  if (!inView) return false;
  const searchable = [
    row.requirement.id,
    row.requirement.title,
    row.requirement.outcome,
    ...teamAcceptanceItems(row.requirement).map((item) => item.text),
    owner?.id,
    owner?.name,
    pendingHandoff?.to.id,
    pendingHandoff?.to.name,
  ]
    .filter(Boolean)
    .join('\n')
    .normalize('NFKC')
    .toLowerCase();
  return query.q
    .split(' ')
    .filter(Boolean)
    .every((term) => searchable.includes(term));
}

export class TeamWorkQueryError extends Error {
  constructor(
    readonly status: 400 | 409 | 502 | 503,
    message: string,
  ) {
    super(message);
    this.name = 'TeamWorkQueryError';
  }
}
