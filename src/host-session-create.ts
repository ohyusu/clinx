import { join } from 'node:path';
import { z } from 'zod';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { CodexSocket, object, type NativeMessage, type SocketIdentity } from './codex-socket.js';
import { hostDirectory } from './host-sessions.js';
import { taskPath } from './task.js';
import {
  hostSessionCreateInputSchema,
  hostSessionCreateRequestSchema,
  hostSessionCreateResultSchema,
} from './schema.js';

const sessionId = z
  .string()
  .uuid()
  .regex(/^[a-f0-9-]+$/);
const dispatchSchema = z.strictObject({
  id: sessionId,
  taskId: z.string(),
  requestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  attemptedAt: z.string().datetime(),
});
function pathFor(task: string, id: string) {
  taskPath(task);
  sessionId.parse(id);
  return `.clinx/browser-host-sessions/${task}/${id}`;
}
async function read(root: string, path: string) {
  return JSON.parse(
    (await readBounded(await boundedPath(root, path), 64 * 1024)).toString('utf8'),
  ) as unknown;
}
export async function inspectHostSessionCreation(root: string, task: string, id: string) {
  const path = pathFor(task, id);
  const request = hostSessionCreateRequestSchema.parse(
    await read(root, join(path, 'request.json')),
  );
  if (request.taskId !== task || request.input.id !== id)
    throw new Error('Session creation request identity changed');
  let dispatch = null;
  try {
    dispatch = dispatchSchema.parse(await read(root, join(path, 'dispatch.json')));
    if (
      dispatch.id !== id ||
      dispatch.taskId !== task ||
      dispatch.requestDigest !== sha256(canonical(request))
    )
      throw new Error('Session creation dispatch identity changed');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let result = null;
  try {
    result = hostSessionCreateResultSchema.parse(await read(root, join(path, 'result.json')));
    if (
      result.taskId !== task ||
      result.id !== id ||
      result.requestDigest !== sha256(canonical(request))
    )
      throw new Error('Session creation result identity changed');
    if (
      (result.dispatch === 'attempted' && !dispatch) ||
      (result.state === 'not-created' && dispatch)
    )
      throw new Error('Session creation result conflicts with its dispatch record');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return { request, result, state: result?.state ?? 'unknown' };
}

// Explicit creation on an existing user-owned host; never starts a host or a work turn.
// The durable reservation precedes thread/start. An uncertain request is never replayed.
export async function createHostSession(
  root: string,
  task: string,
  value: unknown,
  endpoint: SocketIdentity,
  connection?: {
    beforeCreate: () => void;
    validate: (
      native: NativeMessage,
      request: typeof hostSessionCreateRequestSchema._output,
    ) => void;
    retain: (
      client: CodexSocket,
      native: NativeMessage,
      request: typeof hostSessionCreateRequestSchema._output,
    ) => void;
  },
) {
  const input = hostSessionCreateInputSchema.parse(value);
  const target = await hostDirectory(root, task, input.source);
  if (target.digest !== input.expectedDigest)
    throw new Error('Task or source changed; reload before creating a session');
  const directory = await makePrivateDir(root, pathFor(task, input.id));
  const request = hostSessionCreateRequestSchema.parse({
    version: 1,
    taskId: task,
    input,
    cwd: target.directory,
    endpoint: endpoint.path,
    createdAt: new Date().toISOString(),
  });
  try {
    await writeNew(
      await boundedPath(root, join(directory, 'request.json'), true),
      JSON.stringify(request) + '\n',
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const prior = await inspectHostSessionCreation(root, task, input.id);
    if (
      canonical(prior.request.input) !== canonical(input) ||
      prior.request.cwd !== target.directory ||
      prior.request.endpoint !== endpoint.path
    )
      throw new Error('Session creation ID already belongs to another request');
    return prior;
  }
  let client: CodexSocket | undefined,
    native: NativeMessage | undefined,
    attempted = false,
    session: string | null = null,
    error: string | null = null;
  try {
    connection?.beforeCreate();
    client = await CodexSocket.connect(endpoint);
    if (target.digest !== (await hostDirectory(root, task, input.source)).digest)
      throw new Error('Source binding changed before session creation');
    await writeNew(
      await boundedPath(root, join(directory, 'dispatch.json'), true),
      JSON.stringify({
        id: input.id,
        taskId: task,
        requestDigest: sha256(canonical(request)),
        attemptedAt: new Date().toISOString(),
      }) + '\n',
    );
    attempted = true;
    native = object(await client.call('thread/start', { cwd: target.directory }));
    const created = z
      .object({
        thread: z.object({
          id: sessionId,
          cwd: z.string(),
          status: z.object({ type: z.literal('idle') }),
          canAcceptDirectInput: z.boolean().nullable().optional(),
        }),
      })
      .parse(native);
    session = created.thread.id;
    if (created.thread.cwd !== target.directory || created.thread.canAcceptDirectInput === false)
      throw new Error('Created session directory or input capability did not match');
    if (target.digest !== (await hostDirectory(root, task, input.source)).digest)
      throw new Error(
        'Source binding changed during session creation; inspect the recorded session',
      );
    connection?.validate(native, request);
  } catch (cause) {
    error = String(cause).slice(0, 8192);
  }
  const result = hostSessionCreateResultSchema.parse({
    version: 1,
    taskId: task,
    id: input.id,
    requestDigest: sha256(canonical(request)),
    state: error === null ? 'created' : attempted ? 'unknown' : 'not-created',
    dispatch: attempted ? 'attempted' : 'not-sent',
    session,
    finishedAt: new Date().toISOString(),
    error,
  });
  let retained = false;
  try {
    await writeNew(
      await boundedPath(root, join(directory, 'result.json'), true),
      JSON.stringify(result) + '\n',
    );
    const record = await inspectHostSessionCreation(root, task, input.id);
    if (record.state === 'created' && client && native && connection) {
      connection.retain(client, native, request);
      retained = true;
    }
    return record;
  } finally {
    if (!retained) client?.close();
  }
}
