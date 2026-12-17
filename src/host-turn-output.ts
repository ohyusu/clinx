import { z } from 'zod';
import { hostTurnOutputSchema, hostTurnResultSchema, type HostTurnOutput } from './schema.js';

export const HOST_TURN_OUTPUT_BYTES = 256 * 1024;
const TEXT_LIMIT = 64 * 1024;
const itemId = z.string().min(1).max(128);
const path = z.string().min(1).max(4096);
const nativeMessage = z.object({
  id: itemId,
  text: z.string(),
  phase: z.enum(['commentary', 'final_answer']).nullable().optional(),
});
const nativeChange = z.object({
  path,
  kind: z.discriminatedUnion('type', [
    z.object({ type: z.literal('add') }),
    z.object({ type: z.literal('delete') }),
    z.object({ type: z.literal('update'), move_path: path.nullable().optional() }),
  ]),
  diff: z.string(),
});
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
/** Output metadata is optional evidence, independent of the strict execution
 * result. Unknown core fields and malformed execution identities still fail. */
export function parseHostTurnResult(value: unknown) {
  const record = object(value);
  if (!record) throw new Error('Invalid host turn result object');
  const { outputDigest, outputIssue, ...core } = record;
  const result = hostTurnResultSchema.omit({ outputDigest: true, outputIssue: true }).parse(core);
  if (result.refusal && (result.state !== 'not-started' || result.turn !== null))
    throw new Error('Refusal metadata cannot describe a submitted or unknown turn');
  const metadata = hostTurnResultSchema.pick({ outputDigest: true, outputIssue: true }).safeParse({
    ...(outputDigest !== undefined ? { outputDigest } : {}),
    ...(outputIssue !== undefined ? { outputIssue } : {}),
  });
  return {
    result: metadata.success ? { ...result, ...metadata.data } : result,
    outputIssue: metadata.success
      ? null
      : 'Host output unavailable: invalid output metadata in terminal result',
  };
}
function prefix(text: string, length: number) {
  let result = text.slice(0, length);
  // Do not create an unpaired surrogate when shortening a valid Unicode string.
  if (result.length < text.length && /[\uD800-\uDBFF]$/.test(result)) result = result.slice(0, -1);
  return result;
}
export function serializeHostTurnOutput(output: HostTurnOutput) {
  const bytes = JSON.stringify(hostTurnOutputSchema.parse(output)) + '\n';
  if (Buffer.byteLength(bytes) > HOST_TURN_OUTPUT_BYTES)
    throw new Error('Host output exceeds archive limit');
  return bytes;
}

/** Only selected, completed display items are retained. Paths and diffs are host
 * observations; this collector never opens files or verifies applied changes. */
export class HostTurnOutputCollector {
  private value: HostTurnOutput;
  constructor(
    binding: Pick<HostTurnOutput, 'id' | 'taskId' | 'requestDigest' | 'threadId' | 'turnId'>,
  ) {
    this.value = hostTurnOutputSchema.parse({
      version: 1,
      ...binding,
      recordedAt: new Date().toISOString(),
      messages: [],
      fileChanges: [],
      diff: null,
      incomplete: false,
    });
  }
  incomplete() {
    this.value.incomplete = true;
  }
  snapshot(): HostTurnOutput {
    return structuredClone(this.value);
  }
  private text(value: string) {
    const truncated = value.length > TEXT_LIMIT;
    if (truncated) this.incomplete();
    return { text: prefix(value, TEXT_LIMIT), truncated };
  }
  private bound() {
    while (Buffer.byteLength(JSON.stringify(this.value) + '\n') > HOST_TURN_OUTPUT_BYTES) {
      this.incomplete();
      const fields = [
        ...this.value.messages.map((value) => ({ value, key: 'text' as const })),
        ...this.value.fileChanges.flatMap((item) =>
          item.changes.map((value) => ({ value, key: 'diff' as const })),
        ),
        ...(this.value.diff ? [{ value: this.value.diff, key: 'text' as const }] : []),
      ];
      const largest = fields.sort((a, b) => {
        const size = (entry: (typeof fields)[number]) =>
          entry.key === 'text'
            ? ('text' in entry.value ? entry.value.text : '').length
            : ('diff' in entry.value ? entry.value.diff : '').length;
        return size(b) - size(a);
      })[0];
      if (largest?.key === 'text' && 'text' in largest.value && largest.value.text.length) {
        largest.value.text = prefix(largest.value.text, Math.floor(largest.value.text.length / 2));
        largest.value.truncated = true;
      } else if (largest?.key === 'diff' && 'diff' in largest.value && largest.value.diff.length) {
        largest.value.diff = prefix(largest.value.diff, Math.floor(largest.value.diff.length / 2));
        largest.value.truncated = true;
      } else if (this.value.fileChanges.length) this.value.fileChanges.shift();
      else if (this.value.messages.length) this.value.messages.shift();
      else throw new Error('Host output identity exceeds archive limit');
    }
  }
  observe(method: string, value: unknown) {
    if (!['item/completed', 'turn/diff/updated'].includes(method)) return;
    const params = object(value);
    if (!params || params.threadId !== this.value.threadId || params.turnId !== this.value.turnId)
      return;
    try {
      if (method === 'turn/diff/updated') {
        if (typeof params.diff !== 'string') {
          this.value.diff = null;
          throw new Error('Malformed native aggregate diff');
        }
        this.value.diff = this.text(params.diff);
      } else {
        const item = object(params.item);
        if (!item || typeof item.type !== 'string') throw new Error('Malformed native item');
        if (!['agentMessage', 'fileChange'].includes(item.type)) return;
        // A later completed item replaces an earlier item with the same identity,
        // including quarantining an earlier value if its replacement is malformed.
        if (typeof item.id === 'string') {
          this.value.messages = this.value.messages.filter((entry) => entry.id !== item.id);
          this.value.fileChanges = this.value.fileChanges.filter((entry) => entry.id !== item.id);
        }
        if (item.type === 'agentMessage') {
          const message = nativeMessage.parse(item);
          this.value.messages.push({
            id: message.id,
            ...this.text(message.text),
            phase: message.phase ?? null,
          });
          if (this.value.messages.length > 64) {
            this.value.messages.shift();
            this.incomplete();
          }
        } else {
          const change = z
            .object({
              id: itemId,
              status: z.enum(['inProgress', 'completed', 'failed', 'declined']),
              changes: z.array(z.unknown()),
            })
            .parse(item);
          const changes: HostTurnOutput['fileChanges'][number]['changes'] = [];
          for (const raw of change.changes.slice(0, 64)) {
            const parsed = nativeChange.safeParse(raw);
            if (!parsed.success) {
              this.incomplete();
              continue;
            }
            const entry = parsed.data,
              limited = this.text(entry.diff);
            changes.push({
              path: entry.path,
              kind: entry.kind.type,
              movePath: entry.kind.type === 'update' ? (entry.kind.move_path ?? null) : null,
              diff: limited.text,
              truncated: limited.truncated,
            });
          }
          if (change.changes.length > 64) this.incomplete();
          this.value.fileChanges.push({ id: change.id, status: change.status, changes });
          if (this.value.fileChanges.length > 32) {
            this.value.fileChanges.shift();
            this.incomplete();
          }
        }
      }
      this.value.recordedAt = new Date().toISOString();
      this.bound();
    } catch {
      // Output format changes cannot erase a separately confirmed terminal state.
      this.incomplete();
    }
  }
}
