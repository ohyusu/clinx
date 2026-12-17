import { randomBytes } from 'node:crypto';
import { Id, Principal, Role } from '../schema.js';
import { ensure, bytesHash } from '../identity.js';
import type { Connection, Database, Row } from './database.js';

const self = { actor: 'self', roles: Role.options, epoch: 1 };
export type Member = Omit<Principal, 'project'>;
export type Access = { mode: 'personal' } | { mode: 'team'; token: string };
export function roles(user: Principal, ...allowed: Role[]) {
  ensure(
    allowed.some((r) => user.roles.includes(r)),
    'FORBIDDEN',
    'This action is outside your project role',
    403,
  );
}
function profile(project: string, row: Row) {
  ensure(
    (row.limited_work === null || row.expires !== null) &&
      (row.expires === null || (typeof row.expires === 'string' && /^\d{16}$/.test(row.expires))),
    'UNAVAILABLE',
    'Incomplete grant',
    403,
  );
  const accessLimit =
    row.limited_work === null
      ? undefined
      : { work: row.limited_work, expiresAt: Number(row.expires) };
  ensure(
    row.expires === null || Number(row.expires) > Date.now(),
    'UNAVAILABLE',
    'Permission expired',
    403,
  );
  return Principal.parse({
    ...(accessLimit
      ? { accessLimit }
      : row.expires !== null
        ? { projectExpiresAt: Number(row.expires) }
        : {}),
    project,
    actor: row.actor,
    roles: JSON.parse(String(row.roles)),
    epoch: row.epoch,
  });
}
export async function requireMember(tx: Connection, project: string, actor: string) {
  const [row] = await tx.rows(
    'SELECT actor,roles,epoch,limited_work,expires FROM cx_members WHERE project=$1 AND actor=$2 AND active=1',
    project,
    actor,
  );
  ensure(row, 'UNAVAILABLE', 'No active project membership', 403);
  return profile(project, row);
}

export async function authenticate(tx: Connection, project: string, access: Access) {
  if (access.mode === 'personal') {
    const user = await requireMember(tx, project, self.actor);
    const [p] = await tx.rows('SELECT generation FROM cx_projects WHERE project=$1', project);
    ensure(p?.generation === 0, 'UNAVAILABLE', 'Cannot open team data in personal mode', 403);
    return user;
  }
  ensure(
    typeof access.token === 'string' && access.token.length >= 40 && access.token.length <= 256,
    'UNAVAILABLE',
    'Project not available',
    403,
  );
  const [row] = await tx.rows(
    'SELECT actor,roles,epoch,limited_work,expires FROM cx_members WHERE project=$1 AND token=$2 AND active=1',
    project,
    bytesHash(access.token),
  );
  ensure(row, 'UNAVAILABLE', 'Project not available', 403);
  return profile(project, row);
}
export async function initPersonal(db: Database, project: string) {
  Id.parse(project);
  await db.transact(project, true, async (tx) => {
    const n = await tx.run(
      'INSERT INTO cx_projects(project,generation) VALUES($1,0) ON CONFLICT DO NOTHING',
      project,
    );
    if (n)
      await tx.run(
        'INSERT INTO cx_members(project,actor,roles,epoch,token,active) VALUES($1,$2,$3,1,NULL,1)',
        project,
        self.actor,
        JSON.stringify(self.roles),
      );
    await authenticate(tx, project, { mode: 'personal' });
  });
}
export async function initTeam(db: Database, project: string, actor: string) {
  Id.parse(project);
  Id.parse(actor);
  const token = randomBytes(32).toString('base64url');
  await db.transact(project, true, async (tx) => {
    const n = await tx.run(
      'INSERT INTO cx_projects(project,generation) VALUES($1,1) ON CONFLICT DO NOTHING',
      project,
    );
    ensure(n === 1, 'EXISTS', 'Project already exists', 409);
    await tx.run(
      'INSERT INTO cx_members(project,actor,roles,epoch,token,active) VALUES($1,$2,$3,1,$4,1)',
      project,
      actor,
      JSON.stringify(['owner']),
      bytesHash(token),
    );
  });
  return token;
}
export async function setMember(
  db: Database,
  project: string,
  access: Access,
  actor: string,
  grants: Role[],
  expected: number,
  limit?: NonNullable<Principal['accessLimit']>,
  projectExpiresAt?: number,
) {
  Id.parse(project);
  Id.parse(actor);
  ensure(access.mode === 'team', 'PERSONAL', 'A personal workspace has no shared members');
  ensure(
    Array.isArray(grants) && grants.length <= Role.options.length,
    'BAD_GRANT',
    'Unexpected roles',
  );
  const selected = [...new Set(grants.map((r) => Role.parse(r)))].sort();
  const boundary = Principal.shape.accessLimit.parse(limit);
  const until = Principal.shape.projectExpiresAt.parse(projectExpiresAt);
  if (until !== undefined)
    ensure(
      !boundary && selected.length && !selected.includes('owner') && until > Date.now(),
      'BAD_GRANT',
      'Project expiry requires a non-owner grant and a future timestamp',
    );
  const expiresAt = boundary?.expiresAt ?? until;
  if (boundary)
    ensure(
      selected.length &&
        selected.every((role) => role === 'reader' || role === 'reviewer') &&
        boundary.expiresAt > Date.now(),
      'BAD_GRANT',
      'Use an existing work, reader or reviewer roles and a future expiry',
    );
  const token = selected.length ? randomBytes(32).toString('base64url') : null;
  return db.transact(project, true, async (tx) => {
    const sender = await authenticate(tx, project, access);
    roles(sender, 'owner');
    if (boundary) {
      const [available] = await tx.rows(
        'SELECT work FROM cx_works WHERE project=$1 AND work=$2',
        project,
        boundary.work,
      );
      ensure(available, 'NOT_FOUND', 'Unknown work', 404);
    }
    ensure(
      expiresAt === undefined || expiresAt > Date.now(),
      'BAD_GRANT',
      'Permission already expired',
    );
    ensure(actor !== sender.actor, 'SELF_CHANGE', 'Another owner must change your roles');
    const [row] = await tx.rows(
      'SELECT epoch FROM cx_members WHERE project=$1 AND actor=$2',
      project,
      actor,
    );
    ensure((row?.epoch ?? 0) === expected, 'STALE', 'Membership has changed', 409);
    ensure(row || token, 'NOT_FOUND', 'Member not found', 404);
    const epoch = expected + 1;
    await tx.run(
      `INSERT INTO cx_members(project,actor,roles,epoch,token,active,limited_work,expires) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT(project,actor) DO UPDATE SET roles=excluded.roles,epoch=excluded.epoch,token=excluded.token,active=excluded.active,limited_work=excluded.limited_work,expires=excluded.expires`,
      project,
      actor,
      JSON.stringify(selected),
      epoch,
      token ? bytesHash(token) : null,
      token ? 1 : 0,
      boundary?.work ?? null,
      expiresAt === undefined ? null : String(expiresAt).padStart(16, '0'),
    );
    await tx.run('UPDATE cx_projects SET generation=generation+1 WHERE project=$1', project);
    return {
      actor,
      epoch,
      roles: selected,
      token,
      ...(boundary
        ? { accessLimit: boundary }
        : until !== undefined
          ? { projectExpiresAt: until }
          : {}),
    };
  });
}
