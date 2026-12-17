import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { projectSet } from '../linked.js';
import type { RunResult, RunState } from '../runner.js';

export const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);
export const hostIdentifier = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const path = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^[^\u0000-\u001f\u007f]+$/);
export const executionInputSchema = z
  .strictObject({
    id: key,
    host: z.enum(['command', 'codex', 'claude']),
    executable: path,
    cwd: path,
    additionalWriteRoots: z.array(path).min(1).max(11).optional(),
    args: z
      .array(
        z
          .string()
          .max(16384)
          .regex(/^[^\u0000]*$/),
      )
      .max(128)
      .default([]),
    stdin: z.string().max(65536).optional(),
    prompt: z.string().trim().min(1).max(100000).optional(),
    timeoutMs: z.number().int().min(10).max(3600000).default(120000),
    maxOutputBytes: z.number().int().min(1).max(8388608).default(262144),
    resources: z
      .array(z.string().regex(/^[a-z0-9][a-z0-9:._-]{0,127}$/))
      .max(64)
      .default([]),
    inputs: z.array(path).max(128).default([]),
    targetRevision: key.optional(),
    expiresAt: z.number().int().positive().safe().optional(),
    retainOutput: z.boolean().default(false),
    session: z.string().uuid().optional(),
    priorTurn: hostIdentifier.optional(),
  })
  .superRefine((r, ctx) => {
    if (
      r.additionalWriteRoots &&
      (r.host === 'command' ||
        r.resources.length ||
        r.additionalWriteRoots.some((p) => !isAbsolute(p)))
    ) {
      ctx.addIssue({
        code: 'custom',
        message:
          'Additional write directories require a native host with absolute directories and exclusive execution.',
      });
    }
    if (r.priorTurn !== undefined && (r.host !== 'codex' || !r.session))
      ctx.addIssue({
        code: 'custom',
        message: 'Select the original Codex session when specifying its prior turn.',
      });
    for (const resource of r.resources)
      if (resource.startsWith('port:')) {
        const port = Number(resource.slice(5));
        if (!Number.isInteger(port) || port < 1 || port > 65535 || resource !== 'port:' + port)
          ctx.addIssue({ code: 'custom', message: 'Use port:1 through port:65535' });
      }
    if (
      r.host === 'command'
        ? !!r.prompt || !!r.session
        : r.stdin !== undefined ||
          !r.prompt ||
          r.args.length > 0 ||
          (r.host !== 'codex' && r.session)
    )
      ctx.addIssue({
        code: 'custom',
        message:
          'Commands take arguments. Hosts take a prompt. Only Codex supports selecting an existing session.',
      });
  });
// A retained reference cannot carry a prompt, new input files or program arguments.
export const retainedTurnSchema = z.strictObject({
  workId: key,
  id: key,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  revision: key,
  session: hostIdentifier,
  turn: hostIdentifier,
  cwd: path,
  executable: path,
  timeoutMs: executionInputSchema.shape.timeoutMs.removeDefault(),
  maxOutputBytes: executionInputSchema.shape.maxOutputBytes.removeDefault(),
});
export const executionPlanSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({ request: executionInputSchema, after: z.array(key).max(32).default([]) }),
    )
    .min(1)
    .max(32),
  parallelism: z.number().int().min(1).max(4).default(1),
});
export const executionSchemas = {
  'execution-input': executionInputSchema,
  'execution-plan': executionPlanSchema,
};
export type ExecutionInput = z.input<typeof executionInputSchema>;
export type Request = z.output<typeof executionInputSchema>;
export type ExecutionState = RunState | 'running' | 'waiting' | 'conflict';
export type Question = {
  digest: string;
  kind: string;
  detail: string;
  decision: 'allow' | 'deny' | null;
  claimed: boolean;
};
export type ExecutionResult = Omit<RunResult, 'state'> & {
  id: string;
  workId: string;
  digest: string;
  state: ExecutionState;
  host: Request['host'];
  startedAt: number;
  updatedAt: number;
  expiresAt: number | null;
  revision: string | null;
  session: string | null;
  turn: string | null;
  progress: string;
  question: Question | null;
  stopRequested: boolean;
  holdsResources: boolean;
  review: string | null;
};
export type ExecutionSummary = Omit<ExecutionResult, 'stdout' | 'stderr'>;
export function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function requestIdentity(workId: string, input: ExecutionInput) {
  key.parse(workId);
  const request = executionInputSchema.parse(input);
  request.resources = [...new Set(request.resources)].sort();
  request.inputs = [...new Set(request.inputs)].sort();
  return { request, requestDigest: hash({ workId, request }) };
}
function identity(file: string, limit: number) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size > limit) throw Error('Expected a bounded regular file');
    const digest = createHash('sha256'),
      chunk = Buffer.alloc(65536);
    let size = 0,
      n;
    while ((n = readSync(fd, chunk, 0, chunk.length, null))) {
      size += n;
      if (size > limit) throw Error('File exceeded inspection limit');
      digest.update(chunk.subarray(0, n));
    }
    const after = fstatSync(fd);
    if (size !== before.size || before.ctimeMs !== after.ctimeMs)
      throw Error('File changed during inspection');
    return {
      sha256: digest.digest('hex'),
      dev: before.dev,
      ino: before.ino,
      mode: before.mode,
      size,
    };
  } finally {
    closeSync(fd);
  }
}
export function executionBinding(
  scope: string,
  request: Pick<Request, 'cwd' | 'executable' | 'inputs'>,
) {
  if (!isAbsolute(request.cwd) || !isAbsolute(request.executable))
    throw Error('Use absolute paths for executable and cwd');
  const cwd = realpathSync(request.cwd),
    executable = realpathSync(request.executable);
  const dir = lstatSync(cwd);
  if (!dir.isDirectory()) throw Error('Working directory required');
  let left = 64 * 1024 * 1024;
  const inputs = request.inputs.map((name) => {
    if (
      isAbsolute(name) ||
      relative(cwd, resolve(cwd, name)) !== name ||
      name.split('/').includes('..')
    )
      throw Error('An input must be a normalized relative path inside cwd');
    const file = join(cwd, name);
    if (realpathSync(dirname(file)) !== dirname(file))
      throw Error('Symbolic input directories are not allowed');
    const fact = identity(file, left);
    left -= fact.size;
    return { name, ...fact };
  });
  return {
    scope: resolve(scope),
    uid: process.getuid?.(),
    cwd,
    dev: dir.dev,
    ino: dir.ino,
    executable,
    binary: identity(executable, 512 * 1024 * 1024),
    inputs,
  };
}
// The extra directory grant belongs only to a new, explicitly approved turn.
// A read of retained history never reuses the grant.
export function directoryGrant(scope: string, request: Request) {
  if (!request.additionalWriteRoots) return;
  const selected = projectSet(
    request.cwd,
    request.additionalWriteRoots.map((root, i) => ({ id: 'root' + i, root })),
    realpathSync(scope),
  );
  return selected.links!.map(({ root }, i) => {
    if (root !== request.additionalWriteRoots![i])
      throw Error('Use a canonical, direct project path');
    const entry = lstatSync(root, { bigint: true });
    return { root, id: hash([String(entry.dev), String(entry.ino), String(entry.birthtimeNs)]) };
  });
}
export function previewExecution(scope: string, workId: string, input: ExecutionInput) {
  const { request, requestDigest } = requestIdentity(workId, input);
  const binding = executionBinding(scope, request);
  const additional = directoryGrant(scope, request);
  const digest = hash({ protocol: 1, requestDigest, binding, additional });
  return {
    digest,
    workId,
    request,
    binding,
    ...(additional ? { additional } : {}),
    warning:
      'Runs the reviewed executable as your OS user. Host settings, hooks and existing access apply. This does not establish a sandbox or acceptance.',
  };
}
