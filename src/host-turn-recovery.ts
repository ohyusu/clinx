import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { CodexSocket, object, socketIdentity, type SocketIdentity } from './codex-socket.js';
import { hostTurnRecoverySchema, type HostTurnRecovery } from './schema.js';

export type HostTurnRecoveryBinding = Omit<
  HostTurnRecovery,
  'version' | 'state' | 'errorPresent' | 'observedAt' | 'turnId' | 'ackDigest'
> & { turnId: string | null; ackDigest: string | null };

const unavailable =
  'The saved native-history reconciliation is unavailable or does not match the original records.';
const terminal = new Set(['completed', 'failed', 'interrupted']);

/** Validate retained evidence without opening a native connection. */
export async function readHostTurnRecovery(
  root: string,
  directory: string,
  binding: HostTurnRecoveryBinding,
  recordedState: string | null,
) {
  try {
    const bytes = await readBounded(
      await boundedPath(root, `${directory}/recovery.json`),
      64 * 1024,
    );
    const recovery = hostTurnRecoverySchema.parse(JSON.parse(bytes.toString('utf8')));
    const {
      version: _version,
      state,
      errorPresent: _error,
      observedAt: _at,
      ...identity
    } = recovery;
    if (canonical(identity) !== canonical(binding)) {
      // A separately retained terminal result may arrive after a read-only
      // reconciliation. It remains the original authority for execution state.
      const { resultDigest: _old, ...oldIdentity } = identity;
      const { resultDigest: _current, ...currentIdentity } = binding;
      if (
        terminal.has(recordedState ?? '') &&
        canonical(oldIdentity) === canonical(currentIdentity)
      ) {
        if (state !== recordedState)
          return {
            nativeRecovery: null,
            nativeRecoveryIssue:
              'Native-history reconciliation conflicts with the recorded terminal result.',
          };
        return { nativeRecovery: null, nativeRecoveryIssue: null };
      }
      throw new Error(unavailable);
    }
    if (recordedState !== null && recordedState !== 'unknown') {
      if (state !== recordedState)
        return {
          nativeRecovery: null,
          nativeRecoveryIssue:
            'Native-history reconciliation conflicts with the recorded terminal result.',
        };
      return { nativeRecovery: null, nativeRecoveryIssue: null };
    }
    return { nativeRecovery: recovery, nativeRecoveryIssue: null };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { nativeRecovery: null, nativeRecoveryIssue: null };
    return { nativeRecovery: null, nativeRecoveryIssue: unavailable };
  }
}

const nativeThread = z.object({ id: z.string(), cwd: z.string() });
const nativeTurn = z.object({
  id: z.string().min(1).max(128),
  status: z.enum(['completed', 'failed', 'interrupted', 'inProgress']),
  error: z.unknown().optional(),
});
const nativePage = z.object({
  data: z.array(nativeTurn).max(50),
  nextCursor: z.string().min(1).max(4096).nullable(),
});
type RecoveryCheck =
  { state: 'confirmed'; recovery: HostTurnRecovery } | { state: 'unresolved'; reason: string };

/** Read only the original endpoint and acknowledged turn. No resume, goal,
 * session creation, input, interruption, or full-history hydration belongs here. */
export async function observeHostTurnRecovery(
  endpoint: SocketIdentity,
  binding: HostTurnRecoveryBinding,
): Promise<RecoveryCheck> {
  if (!binding.turnId || !binding.ackDigest)
    return { state: 'unresolved', reason: 'The original native turn identity is unavailable.' };
  if (canonical(endpoint) !== canonical(binding.socket))
    return {
      state: 'unresolved',
      reason: 'The connected native endpoint does not match the original socket identity.',
    };
  let client: CodexSocket | undefined;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    client = await CodexSocket.connect(endpoint);
    timer = setTimeout(() => {
      timedOut = true;
      client?.close();
    }, 20000);
    const metadata = async () => {
      const thread = nativeThread.parse(
        object(
          await client!.call('thread/read', {
            threadId: binding.threadId,
            includeTurns: false,
          }),
        ).thread,
      );
      if (thread.id !== binding.threadId || thread.cwd !== binding.cwd)
        throw new Error('Native thread identity or directory mismatch');
    };
    await metadata();
    const cursors = new Set<string>(),
      turns = new Set<string>();
    let cursor: string | undefined,
      bytes = 0;
    for (let index = 0; index < 8; index++) {
      const raw = await client.call('thread/turns/list', {
        threadId: binding.threadId,
        limit: 50,
        sortDirection: 'desc',
        itemsView: 'summary',
        ...(cursor ? { cursor } : {}),
      });
      bytes += Buffer.byteLength(JSON.stringify(raw));
      if (bytes > 1024 * 1024)
        return {
          state: 'unresolved',
          reason: 'Native history exceeded the bounded reconciliation read budget.',
        };
      const page = nativePage.parse(raw);
      if (page.nextCursor !== null && cursors.has(page.nextCursor))
        return {
          state: 'unresolved',
          reason: 'Native history repeated a pagination cursor; no outcome was inferred.',
        };
      let selected: z.infer<typeof nativeTurn> | undefined;
      for (const turn of page.data) {
        if (turns.has(turn.id))
          return {
            state: 'unresolved',
            reason: 'Native history repeated a turn identity; no outcome was inferred.',
          };
        turns.add(turn.id);
        if (turn.id === binding.turnId) selected = turn;
      }
      if (selected) {
        if (selected.status === 'inProgress')
          return {
            state: 'unresolved',
            reason: 'The original native turn is still in progress; no outcome was inferred.',
          };
        if (selected.status === 'completed' && selected.error != null)
          return {
            state: 'unresolved',
            reason: 'Native history returned an inconsistent terminal outcome.',
          };
        await metadata();
        if (canonical(await socketIdentity(endpoint.path)) !== canonical(endpoint))
          throw new Error('Native socket changed during reconciliation');
        return {
          state: 'confirmed',
          recovery: hostTurnRecoverySchema.parse({
            version: 1,
            ...binding,
            state: selected.status,
            errorPresent: selected.error != null,
            observedAt: new Date().toISOString(),
          }),
        };
      }
      if (page.nextCursor === null)
        return {
          state: 'unresolved',
          reason:
            'The original turn was not found in native history; absence does not prove it never started.',
        };
      cursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
    return {
      state: 'unresolved',
      reason: 'The original turn was not found within the bounded native-history pages.',
    };
  } catch {
    return {
      state: 'unresolved',
      reason: timedOut
        ? 'Native-history reconciliation timed out; the original outcome remains unresolved.'
        : 'Native history could not be verified through the original endpoint; no outcome was inferred.',
    };
  } finally {
    if (timer) clearTimeout(timer);
    client?.close();
  }
}

/** Digests describe original record values; optional output parsing must not
 * silently remove malformed fields from the retained result baseline. */
export function hostTurnRecordDigest(value: unknown) {
  return value == null ? null : sha256(canonical(value));
}
