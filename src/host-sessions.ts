import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { canonical, sha256, sourceRoots } from './files.js';
import { openWorkspace, taskSources, verificationDefinition } from './workspace.js';
import { readTaskDefinition, readCheckpoint } from './task.js';
import { continuationFocus } from './task-focus.js';
import { validateTask, hostSessionsInputSchema, type HostSessionPage } from './schema.js';
import { version } from './version.js';
import { listClaudeSessions } from './claude-sessions.js';

export async function hostSessionScopes(
  root: string,
  taskId: string,
  options: { includeIntent?: boolean } = {},
) {
  const workspace = await openWorkspace(root),
    task = validateTask(await readTaskDefinition(workspace, taskId), workspace.config);
  const scopes: { source: string | null; directory: string | null; issue: string | null }[] = [
    { source: null, directory: workspace.root, issue: null },
  ];
  for (const source of taskSources(workspace, task)) {
    try {
      const roots = await sourceRoots(workspace.root, { ...workspace.config, sources: [source] });
      scopes.push({ source: source.id, directory: roots.get(source.id)!, issue: null });
    } catch (error) {
      scopes.push({ source: source.id, directory: null, issue: String(error) });
    }
  }
  let recordedIntent;
  if (options.includeIntent) {
    const record = await readCheckpoint(workspace.root, taskId).catch((error) => ({
      checkpoint: null,
      issues: [{ error: String(error) }],
    }));
    recordedIntent = {
      focus: continuationFocus(task.mode, record.checkpoint?.note.focus),
      outcome: task.outcome,
      next: record.checkpoint?.note.next ?? null,
      issue: record.issues.length
        ? record.issues
            .map((issue) => issue.error)
            .join(' · ')
            .slice(0, 4096)
        : null,
    };
  }
  return {
    ...(recordedIntent ? { recordedIntent } : {}),
    task: { id: task.id, title: task.title },
    scopes,
    digest: sha256(canonical({ config: workspace.config, task, scopes })),
  };
}
export async function hostDirectory(root: string, taskId: string, source?: string) {
  const options = await hostSessionScopes(root, taskId),
    selected = options.scopes.find((x) => x.source === (source ?? null));
  if (!selected || !selected.directory)
    throw new Error('Select an available source declared by this task, or its workspace');
  return { directory: selected.directory, digest: options.digest };
}

/** Stable project identity for an explicitly continued repair. Source bytes and
 * Git commits evolve during implementation; source declarations and locations
 * are authority boundaries and remain pinned independently. */
export async function hostSourceBinding(root: string, taskId: string) {
  const workspace = await openWorkspace(root),
    task = validateTask(await readTaskDefinition(workspace, taskId), workspace.config),
    sources = taskSources(workspace, task);
  const bindings = [];
  for (const source of sources) {
    let directory: string | null = null;
    try {
      const roots = await sourceRoots(workspace.root, { ...workspace.config, sources: [source] });
      directory = roots.get(source.id)!;
    } catch {
      // A selected work item may not depend on another unavailable source.
      // Preserve that source's declaration and unavailable state in the digest;
      // hostDirectory and the handoff still validate the selected work scope.
    }
    bindings.push({ ...source, directory });
  }
  return sha256(
    canonical({
      root: workspace.root,
      sources: bindings,
      checks: verificationDefinition(workspace, task).checks.map(
        ({ description: _description, ...check }) => check,
      ),
    }),
  );
}

// A deliberately narrow metadata client. No generic RPC, credentials, account
// operations, thread creation/resumption, turns or repository commands are exposed.
export async function codexSessionPage(directory: string, cursor?: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = spawn('codex', ['app-server', '--stdio'], {
      cwd: tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    const decoder = new StringDecoder('utf8');
    let buffer = '',
      outputBytes = 0,
      errorBytes = 0,
      phase = 1,
      complete = false;
    let result: unknown, failure: Error | undefined;
    let force: ReturnType<typeof setTimeout> | undefined;
    const finish = (error?: Error, value?: unknown) => {
      if (complete) return;
      complete = true;
      failure = error;
      result = value;
      clearTimeout(deadline);
      child.stdin.end();
      child.kill('SIGTERM');
      force = setTimeout(() => child.kill('SIGKILL'), 500);
    };
    const deadline = setTimeout(
      () => finish(new Error('Codex session metadata read timed out after 15 seconds')),
      15000,
    );
    const send = (value: unknown) => {
      if (!complete) child.stdin.write(JSON.stringify(value) + '\n');
    };
    child.stdin.on('error', () => finish(new Error('Codex session metadata transport closed')));
    child.once('error', (error) => {
      clearTimeout(deadline);
      if (force) clearTimeout(force);
      reject(
        new Error(
          `Cannot start Codex metadata reader: ${(error as NodeJS.ErrnoException).code ?? 'spawn error'}`,
        ),
      );
    });
    child.once('close', () => {
      clearTimeout(deadline);
      if (force) clearTimeout(force);
      if (failure) reject(failure);
      else if (!complete)
        reject(new Error('Codex metadata reader exited before a complete response'));
      else resolve(result);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errorBytes += chunk.length;
      if (errorBytes > 64 * 1024) finish(new Error('Codex metadata diagnostics exceeded 64 KiB'));
    });
    child.stdout.on('data', (chunk: Buffer) => {
      if (complete) return;
      outputBytes += chunk.length;
      if (outputBytes > 4 * 1024 * 1024) {
        finish(new Error('Codex metadata output exceeded 4 MiB'));
        return;
      }
      buffer += decoder.write(chunk);
      if (Buffer.byteLength(buffer) > 1024 * 1024) {
        finish(new Error('Codex metadata frame exceeded 1 MiB'));
        return;
      }
      let newline: number;
      while (!complete && (newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        try {
          const message = JSON.parse(line) as Record<string, unknown>;
          if (!message || typeof message !== 'object' || Array.isArray(message))
            throw new Error('Invalid Codex metadata message');
          if ('method' in message) {
            if ('id' in message)
              send({
                id: message.id,
                error: { code: -32601, message: 'Metadata-only client; request not supported' },
              });
            continue;
          }
          if (message.id !== phase) throw new Error('Unexpected Codex metadata response identity');
          if ('error' in message)
            throw new Error(
              'Codex rejected the metadata request; check native version/configuration and use manual session selection if unsupported',
            );
          if (!('result' in message)) throw new Error('Missing Codex metadata result');
          if (phase === 1) {
            phase = 2;
            send({ method: 'initialized', params: {} });
            send({
              id: 2,
              method: 'thread/list',
              params: {
                cwd: directory,
                limit: 25,
                sortKey: 'updated_at',
                sourceKinds: ['cli', 'vscode', 'appServer'],
                useStateDbOnly: true,
                ...(cursor === undefined ? {} : { cursor }),
              },
            });
          } else finish(undefined, message.result);
        } catch (error) {
          finish(error instanceof Error ? error : new Error('Invalid Codex metadata response'));
        }
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'clinx_session_reader', version } },
    });
  });
}
const responseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        name: z.string().max(16384).nullable().optional(),
        preview: z.string().max(16384).optional(),
        cwd: z.string().min(1).max(16384),
        updatedAt: z.number().int().nonnegative().max(8640000000000),
        status: z.object({ type: z.string().min(1).max(64) }),
        canAcceptDirectInput: z.boolean().nullable().optional(),
      }),
    )
    .max(25),
  nextCursor: z.string().min(1).max(4096).nullable(),
});
export function parseHostSessionPage(value: unknown, directory: string) {
  const page = responseSchema.parse(value);
  if (page.data.some((x) => x.cwd !== directory))
    throw new Error('Codex returned a session outside the requested directory');
  if (new Set(page.data.map((x) => x.id)).size !== page.data.length)
    throw new Error('Codex returned duplicate session identities');
  return page;
}
export async function listHostSessions(
  root: string,
  taskId: string,
  value: unknown,
  options: { claudeSdk?: string } = {},
): Promise<HostSessionPage> {
  const input = hostSessionsInputSchema.parse(value),
    before = await hostDirectory(root, taskId, input.source);
  if (input.host === 'claude') {
    if (!options.claudeSdk)
      throw Error(
        'Claude session discovery requires an explicitly selected trusted Claude Agent SDK package (--claude-sdk).',
      );
    const page = await listClaudeSessions(
      before.directory,
      before.digest,
      options.claudeSdk,
      input.cursor,
    );
    if (before.digest !== (await hostDirectory(root, taskId, input.source)).digest)
      throw Error('Task or source binding changed during session discovery; reload');
    return page;
  }
  const page = parseHostSessionPage(
    await codexSessionPage(before.directory, input.cursor),
    before.directory,
  );
  if (before.digest !== (await hostDirectory(root, taskId, input.source)).digest)
    throw new Error('Task or source binding changed during session discovery; reload');
  return {
    host: 'codex',
    directory: before.directory,
    observedAt: new Date().toISOString(),
    sessions: page.data.map((x) => ({
      id: x.id,
      title: (x.name?.trim() || x.preview?.trim() || x.id).slice(0, 400),
      cwd: x.cwd,
      updatedAt: x.updatedAt,
      status: x.status.type,
      selectable:
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(x.id) &&
        ['notLoaded', 'idle'].includes(x.status.type) &&
        x.canAcceptDirectInput !== false,
    })),
    nextCursor: page.nextCursor,
    note: 'Metadata from a temporary native reader, filtered to one exact task directory and interactive CLI/editor/app-server sources. notLoaded/idle does not establish inactivity in another client, ownership, permissions, task identity or readiness. No thread was resumed or turn started. Native startup may update its own logs/cache; clinx requests state-database-only listing without rollout repair. Empty results are not proof that no sessions exist.',
  };
}
