import {
  ArtifactData,
  ArtifactInfo,
  Candidate,
  Command,
  Receipt,
  type Principal,
  type Work,
  artifactMaxBytes,
} from './schema.js';
import { ensure, bytesHash, digest, Fault } from './identity.js';
import { requireMember, roles } from './storage/access.js';
import type { Connection } from './storage/database.js';
import { candidateId } from './verify.js';

type Upload = Extract<Command, { type: 'attach' }>;
type Removal = Extract<Command, { type: 'detach' }>;
export const maxLifetime = 7 * 24 * 60 * 60 * 1000;
export const artifactQuota = 2 * artifactMaxBytes;
const mismatch = 'File bytes do not match the component manifest';
const missing = 'File not available';

export function verifyBytes(info: Pick<ArtifactInfo, 'size' | 'artifact'>, content: string) {
  ensure(
    typeof content === 'string' && content.length === 4 * Math.ceil(info.size / 3),
    'ARTIFACT_MISMATCH',
    mismatch,
    409,
  );
  const data = Buffer.from(content, 'base64');
  ensure(
    data.length === info.size &&
      data.toString('base64') === content &&
      bytesHash(data) === info.artifact,
    'ARTIFACT_MISMATCH',
    mismatch,
    409,
  );
  return data;
}

export function decodeArtifact(input: ArtifactData) {
  const { info, content } = ArtifactData.parse(input);
  const data = verifyBytes(info, content);
  ensure(info.status === 'available' && info.expiresAt > Date.now(), 'EXPIRED', missing, 409);
  return data;
}

async function active(
  tx: Connection,
  w: Work,
  actor: string | null,
  role: 'contributor' | 'reviewer',
) {
  if (!actor) return null;
  try {
    const member = await requireMember(tx, w.project, actor);
    if (!member.roles.includes(role) || (member.accessLimit && member.accessLimit.work !== w.work))
      return null;
    return member.epoch;
  } catch (error) {
    if (error instanceof Fault && error.code === 'UNAVAILABLE') return null;
    throw error;
  }
}

// Receipts carry provenance, never bytes or the sender's local filename.
async function inventory(tx: Connection, w: Work, u: Principal) {
  const rows = await tx.rows(
    `SELECT f.component,f.seq,l.actor,l.request,l.body,l.receipt,l.hash FROM cx_files f
    LEFT JOIN cx_log l ON l.project=f.project AND l.work=f.work AND l.seq=f.seq
    WHERE f.project=$1 AND f.work=$2 ORDER BY f.seq`,
    w.project,
    w.work,
  );
  const publisherEpoch = rows.length ? await active(tx, w, w.author, 'contributor') : null;
  const canPublish = u.actor === w.goal.executor && u.roles.includes('contributor');
  const reviewerEpoch =
    rows.length || canPublish ? await active(tx, w, w.assigned, 'reviewer') : null;
  const artifacts: ArtifactInfo[] = [];
  for (const row of rows) {
    const c = Command.parse(JSON.parse(String(row.body)));
    const r = Receipt.parse(JSON.parse(String(row.receipt)));
    ensure(
      c.type === 'attach' &&
        c.project === w.project &&
        c.work === w.work &&
        c.publisher === w.author &&
        c.component === row.component &&
        c.expected + 1 === row.seq &&
        c.rev === w.rev &&
        c.candidate === w.candidate &&
        c.requestId === row.request &&
        c.publisher === row.actor &&
        row.hash === digest({ command: c, mode: 'record' }) &&
        r.requestId === row.request &&
        r.type === c.type &&
        r.work === w.work &&
        r.seq === row.seq &&
        r.seq <= w.seq &&
        r.actor === c.publisher &&
        r.epoch === c.publisherEpoch &&
        r.candidate === c.candidate &&
        r.rev === c.rev &&
        r.window === c.window,
      'INCONSISTENT',
      'File receipt does not match this delivery',
      500,
    );
    const assigned =
      c.recipient !== null &&
      c.recipient === w.assigned &&
      w.assignment <= r.seq &&
      reviewerEpoch !== null &&
      reviewerEpoch === c.recipientEpoch;
    if (
      u.actor !== c.publisher &&
      !u.roles.includes('owner') &&
      c.recipient !== null &&
      !(assigned && c.recipient === u.actor)
    )
      continue;
    const authorized =
      publisherEpoch === c.publisherEpoch &&
      (c.recipient === null ? c.recipientEpoch === null : assigned);
    const status = !authorized ? 'inactive' : c.expiresAt <= Date.now() ? 'expired' : 'available';
    if (status !== 'available' && u.actor !== c.publisher && !u.roles.includes('owner')) continue;
    artifacts.push(
      ArtifactInfo.parse({
        component: c.component,
        artifact: c.artifact,
        size: c.size,
        format: c.format,
        expiresAt: c.expiresAt,
        recipient: c.recipient,
        project: c.project,
        work: c.work,
        rev: c.rev,
        candidate: c.candidate,
        seq: r.seq,
        publisher: c.publisher,
        status,
      }),
    );
  }
  return { artifacts, recipientEpoch: canPublish ? reviewerEpoch : null };
}

export async function listArtifacts(tx: Connection, w: Work, u: Principal, shared: boolean) {
  if (!shared || w.archived) return { artifacts: [] as ArtifactInfo[], recipientEpoch: null };
  return inventory(tx, w, u);
}

async function hasComponent(
  tx: Connection,
  w: Work,
  info: Pick<ArtifactInfo, 'artifact' | 'component'>,
) {
  const [row] = await tx.rows(
    'SELECT author,body FROM cx_candidates WHERE project=$1 AND work=$2 AND rev=$3 AND id=$4',
    w.project,
    w.work,
    w.rev,
    w.candidate,
  );
  ensure(row && row.author === w.author, 'INCONSISTENT', 'Missing delivery', 500);
  const content = Candidate.parse(JSON.parse(String(row.body)));
  ensure(candidateId(content) === w.candidate, 'INCONSISTENT', 'Incorrect delivery', 500);
  return content.components.some((x) => x.id === info.component && x.artifact === info.artifact);
}

export async function publishArtifact(
  tx: Connection,
  w: Work,
  u: Principal,
  c: Upload,
  content: string,
) {
  roles(u, 'contributor');
  ensure(
    u.actor === w.author &&
      u.actor === w.goal.executor &&
      c.publisher === u.actor &&
      c.publisherEpoch === u.epoch &&
      c.project === w.project,
    'ASSIGNMENT',
    'Only the current author can share this delivery',
    403,
  );
  const { artifacts, recipientEpoch } = await inventory(tx, w, u);
  ensure(
    c.recipient === null
      ? c.recipientEpoch === null
      : c.recipient !== u.actor &&
          c.recipient === w.assigned &&
          recipientEpoch !== null &&
          recipientEpoch === c.recipientEpoch,
    'ASSIGNMENT',
    'Check the current reviewer and preview again',
    409,
  );
  ensure(await hasComponent(tx, w, c), 'ARTIFACT_MISMATCH', mismatch, 409);
  ensure(
    !artifacts.some((x) => x.component === c.component),
    'DUPLICATE',
    'Withdraw the earlier file before replacing it',
    409,
  );
  ensure(
    artifacts.reduce((n, f) => n + f.size, c.size) <= artifactQuota,
    'QUOTA',
    'Withdraw files to stay within 16 MiB per work',
    409,
  );
  const now = Date.now();
  ensure(
    c.expiresAt > now && c.expiresAt <= now + maxLifetime,
    'EXPIRED',
    'Choose a future expiry within seven days',
    409,
  );
  await tx.run(
    'INSERT INTO cx_files(project,work,component,seq,content) VALUES($1,$2,$3,$4,$5)',
    w.project,
    w.work,
    c.component,
    w.seq,
    content,
  );
}

export async function withdrawArtifact(tx: Connection, w: Work, u: Principal, c: Removal) {
  ensure(
    (u.actor === w.author && u.roles.includes('contributor')) || u.roles.includes('owner'),
    'FORBIDDEN',
    'Only the publisher or owner can withdraw a file',
    403,
  );
  const { artifacts } = await inventory(tx, w, u);
  ensure(
    artifacts.some(
      (f) => f.seq === c.event && f.component === c.component && f.artifact === c.artifact,
    ),
    'NOT_FOUND',
    missing,
    404,
  );
  const count = await tx.run(
    'DELETE FROM cx_files WHERE project=$1 AND work=$2 AND component=$3 AND seq=$4',
    w.project,
    w.work,
    c.component,
    c.event,
  );
  ensure(count === 1, 'STALE', missing, 409);
}

export async function visibleArtifact(tx: Connection, w: Work, u: Principal, seq: number) {
  const { artifacts } = await listArtifacts(tx, w, u, true);
  const info = artifacts.find((f) => f.seq === seq);
  ensure(
    info &&
      info.status === 'available' &&
      (!info.recipient || info.publisher === u.actor || info.recipient === u.actor),
    'NOT_FOUND',
    missing,
    404,
  );
  return info;
}

export async function readArtifact(
  tx: Connection,
  w: Work,
  u: Principal,
  seq: number,
): Promise<ArtifactData> {
  const info = await visibleArtifact(tx, w, u, seq);
  ensure(await hasComponent(tx, w, info), 'ARTIFACT_MISMATCH', mismatch, 409);
  const [row] = await tx.rows(
    'SELECT content FROM cx_files WHERE project=$1 AND work=$2 AND seq=$3',
    w.project,
    w.work,
    seq,
  );
  ensure(row && typeof row.content === 'string', 'NOT_FOUND', missing, 404);
  verifyBytes(info, row.content);
  return { info, content: row.content };
}
