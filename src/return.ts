import { z } from 'zod';
import { boundWork } from './schema.js';
import { canonical, digest, ensure } from './identity.js';
import { Candidate, Hash, Work } from './schema.js';
import { candidateId } from './verify.js';

// A public correlation value, not a credential. Bind the exact saved work
// (including its project, goal, event, assignment and observation window).
export function returnKey(w: Work): string {
  return digest({ kind: 'clinx-return-target/v1', work: Work.parse(w) });
}

export function canReturn(w: Work) {
  const { goal } = w;
  return (
    !w.archived &&
    !w.pending &&
    !w.reply &&
    !goal.pendingRule &&
    ['change', 'preview', 'improvement'].includes(goal.finish) &&
    boundWork(w) &&
    w.agreement.scope.outcome === 'delivery'
  );
}

const payload = z.strictObject({ kind: z.literal('clinx-return'), key: Hash, content: Candidate });
const envelope = payload.extend({ digest: Hash });

export function packageReturn(key: string, content: Candidate) {
  const body = payload.safeParse({ kind: 'clinx-return', key, content });
  ensure(body.success, 'RETURN_INVALID', 'Check the return identifier and captured manifest');
  return { ...body.data, digest: digest(body.data) };
}

// Inspect only. A successful read grants no authority, records no evidence
// and must still be followed by a reviewed, version-checked delivery.
export function readReturn(w: Work, raw: unknown): Candidate {
  const current = Work.parse(w);
  ensure(
    boundWork(current),
    'RETURN_STALE',
    'Recheck the original scope and revision before returning',
    409,
  );
  ensure(canReturn(current), 'RETURN_SCOPE', 'Check the work scope and pending decisions', 409);
  const parsed = envelope.safeParse(raw);
  ensure(
    parsed.success && canonical(raw) === canonical(parsed.data),
    'RETURN_INVALID',
    'Use the complete, unedited return file',
  );
  const { digest: expected, ...body } = parsed.data;
  ensure(digest(body) === expected, 'RETURN_DIGEST', 'The manifest changed. Capture it again', 409);
  ensure(
    body.key === returnKey(current),
    'RETURN_STALE',
    'The work differs or has changed. Check the latest handoff and capture again',
    409,
  );
  ensure(
    candidateId(body.content) !== current.candidate,
    'SAME_CONTENT',
    'This build is already current. Recheck the existing delivery',
    409,
  );
  return body.content;
}
