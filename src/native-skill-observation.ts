import { lstat, unlink } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, readBounded, sha256, withLock, writeNew } from './files.js';
import { hostTurnPath } from './host-turn-records.js';
import { parseHostTurnResult } from './host-turn-output.js';
import {
  hostTurnRequestSchema,
  hostTurnAckSchema,
  nativeSkillReadObservationSchema,
  nativeSkillReadObservationEnvelopeSchema,
  nativeSkillReadRemovalSchema,
  type NativeSkillBinding,
  type NativeSkillReadObservation,
} from './schema.js';
import { ProductMaterialError } from './product-materials.js';

const LIMIT = 256;
const BYTES = 16 * 1024;
type Request = z.infer<typeof hostTurnRequestSchema>;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const selectedIdentity = (skill: NativeSkillBinding) => ({
  snapshotId: skill.snapshotId,
  contentDigest: skill.contentDigest,
  resourceId: skill.resourceId,
  revision: skill.revision,
  resourceDigest: skill.resourceDigest,
  imageDigest: skill.imageDigest,
});
const object = (value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const pathString = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 4096 &&
  !/[\x00-\x1f\x7f]/.test(value);

/** No commands are run or parsed here. The host's classification is a limited
 * observation, not a file read trace. Only a single completed read-classified
 * command item with exit code 0 and an exact lexical entry path can count.
 * Item identities are hashed and deduplicated in memory only. */
export class NativeSkillReadCollector {
  private readonly seen = new Map<string, number | null>();
  private partial = false;
  private readonly selected: NativeSkillBinding[];
  constructor(
    private readonly request: Request,
    private readonly turnId: string,
  ) {
    if (!request.input.observeSkillReads || !request.nativeSkills?.length)
      throw Error('Explicit native read observation consent is required.');
    this.selected = structuredClone(request.nativeSkills);
  }
  observe(method: string, value: unknown) {
    if (method !== 'item/completed') return;
    const params = object(value);
    if (!params || params.threadId !== this.request.input.session || params.turnId !== this.turnId)
      return;
    const item = object(params.item);
    if (!item || item.type !== 'commandExecution') return;
    if (typeof item.id !== 'string' || !item.id.length || item.id.length > 128) {
      this.partial = true;
      return;
    }
    const key = sha256(item.id);
    const actions = item.commandActions;
    const action = Array.isArray(actions) && actions.length === 1 ? object(actions[0]) : null;
    // Codex supplies best-effort action classifications; do not infer a read
    // from raw commands, output, tool names, start events or a successful turn.
    let match: number | null = null;
    if (
      item.status === 'completed' &&
      item.exitCode === 0 &&
      (item.source === 'agent' ||
        item.source === 'unifiedExecStartup' ||
        item.source === 'unifiedExecInteraction') &&
      action?.type === 'read' &&
      pathString(action.path) &&
      pathString(item.cwd) &&
      isAbsolute(item.cwd)
    ) {
      const target = resolve(item.cwd, action.path);
      const found = this.selected.findIndex((skill) => skill.path === target);
      if (found >= 0) match = found;
    }
    if (this.seen.has(key)) {
      if (this.seen.get(key) !== match) {
        this.partial = true;
        this.seen.set(key, null);
      }
      return;
    }
    if (this.seen.size >= LIMIT) {
      this.partial = true;
      return;
    }
    this.seen.set(key, match);
  }
  snapshot(incomplete: boolean, resultDigest: string) {
    const counts = this.selected.map(() => 0);
    for (const index of this.seen.values()) if (index !== null) counts[index]!++;
    return nativeSkillReadObservationSchema.parse({
      version: 1,
      id: this.request.input.id,
      taskId: this.request.taskId,
      requestDigest: sha256(canonical(this.request)),
      resultDigest,
      turnId: this.turnId,
      recordedAt: new Date().toISOString(),
      coverage: this.partial || incomplete ? 'partial' : 'matching-events-only',
      source: 'native-command-read-classification',
      skills: this.selected.map((skill, index) => ({
        ...selectedIdentity(skill),
        completedReadItems: counts[index],
      })),
    });
  }
}
const observationPath = (task: string, id: string) =>
  join(hostTurnPath(task, id), 'skill-read-observation.json');
export async function retainNativeSkillReadObservation(
  root: string,
  value: NativeSkillReadObservation,
) {
  const parsed = nativeSkillReadObservationSchema.parse(value);
  const bytes =
    JSON.stringify({ observation: parsed, recordDigest: sha256(canonical(parsed)) }) + '\n';
  if (Buffer.byteLength(bytes) > BYTES)
    throw Error('Read observation exceeds private metadata limit.');
  await writeNew(await boundedPath(root, observationPath(parsed.taskId, parsed.id), true), bytes);
}
async function core(root: string, task: string, id: string) {
  const dir = hostTurnPath(task, id);
  const request = hostTurnRequestSchema.parse(
    JSON.parse(
      (await readBounded(await boundedPath(root, join(dir, 'request.json')), 256 * 1024)).toString(
        'utf8',
      ),
    ),
  );
  if (request.taskId !== task || request.input.id !== id)
    throw Error('Observation request identity mismatch.');
  return { dir, request, requestDigest: sha256(canonical(request)) };
}
async function observationBytes(root: string, task: string, id: string) {
  const file = await boundedPath(root, observationPath(task, id));
  const info = await lstat(file);
  const uid = process.getuid?.();
  if (!info.isFile() || info.mode & 0o077 || (uid !== undefined && info.uid !== uid))
    throw Error('Expected a private regular observation record.');
  return { file, info, bytes: await readBounded(file, BYTES) };
}
/** Never reads a host-reported path, native history, output archive or
 * conversation. A missing archive (including deletion) cannot establish nonuse. */
export async function readNativeSkillReadObservation(root: string, task: string, id: string) {
  let raw;
  try {
    raw = await observationBytes(root, task, id);
  } catch (error) {
    if (!missing(error)) throw error;
    const { request } = await core(root, task, id);
    return {
      state: request.input.observeSkillReads ? ('not-retained' as const) : ('disabled' as const),
      digest: null,
      observation: null,
    };
  }
  const digest = sha256(raw.bytes);
  try {
    const { dir, request, requestDigest } = await core(root, task, id);
    const { observation, recordDigest } = nativeSkillReadObservationEnvelopeSchema.parse(
      JSON.parse(raw.bytes.toString('utf8')),
    );
    if (recordDigest !== sha256(canonical(observation)))
      throw Error('Observation record digest mismatch.');
    const ack = hostTurnAckSchema.parse(
      JSON.parse(
        (await readBounded(await boundedPath(root, join(dir, 'ack.json')), 16 * 1024)).toString(
          'utf8',
        ),
      ),
    );
    const originalResult = JSON.parse(
      (await readBounded(await boundedPath(root, join(dir, 'result.json')), 256 * 1024)).toString(
        'utf8',
      ),
    );
    const result = parseHostTurnResult(originalResult).result;
    if (
      !request.input.observeSkillReads ||
      !request.nativeSkills ||
      observation.id !== id ||
      observation.taskId !== task ||
      observation.requestDigest !== requestDigest ||
      observation.resultDigest !== sha256(canonical(originalResult)) ||
      ack.requestDigest !== requestDigest ||
      result.requestDigest !== requestDigest ||
      result.id !== id ||
      result.taskId !== task ||
      result.state === 'not-started' ||
      ack.turn !== observation.turnId ||
      result.turn !== observation.turnId ||
      canonical(observation.skills.map(({ completedReadItems: _count, ...skill }) => skill)) !==
        canonical(request.nativeSkills.map(selectedIdentity))
    )
      throw Error('Observation binding mismatch.');
    return { state: 'available' as const, digest, observation };
  } catch {
    // Corrupt or unbound metadata remains removable by its exact byte digest;
    // never display its raw contents or claim a native observation.
    return { state: 'invalid' as const, digest, observation: null };
  }
}
export async function removeNativeSkillReadObservation(
  root: string,
  task: string,
  id: string,
  value: unknown,
) {
  const input = nativeSkillReadRemovalSchema.parse(value);
  return withLock(root, async () => {
    let raw;
    try {
      raw = await observationBytes(root, task, id);
    } catch (error) {
      if (missing(error)) return { removed: false, state: 'not-retained' as const };
      throw error;
    }
    if (sha256(raw.bytes) !== input.digest)
      throw new ProductMaterialError(
        'Observation bytes changed. Read the exact current digest before deletion.',
        409,
      );
    const current = await observationBytes(root, task, id);
    if (
      current.info.dev !== raw.info.dev ||
      current.info.ino !== raw.info.ino ||
      sha256(current.bytes) !== input.digest
    )
      throw new ProductMaterialError('Observation changed before deletion.', 409);
    await unlink(current.file);
    return { removed: true, state: 'not-retained' as const };
  });
}
