import { canonical } from './files.js';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CodexSocket, object, socketIdentity } from './codex-socket.js';
import { reviewHostTurns } from './review-host-turns.js';
import { reviewHostGoals } from './review-host-goals.js';
import {
  hostConnectionInputSchema,
  hostLocalStartInputSchema,
  type HostConnectionAttempt,
  type HostLocalStartAttempt,
  type HostLocalStartRefusal,
} from './schema.js';
import { inspectInstalledCodex, startCodexHost } from './codex-host.js';

type HostAuthentication = {
  state: 'configured' | 'not-required' | 'required' | 'unknown';
  checkedAt: string | null;
};

async function checkedAuthentication(client: CodexSocket): Promise<HostAuthentication> {
  let state: HostAuthentication['state'] = 'unknown';
  try {
    // Explicit connection diagnostics only. refreshToken:false skips a requested
    // proactive refresh; the host may still query workspace routing and recover
    // its own authentication. Never call login, create a thread or run a model.
    // CodexSocket.call bounds this observation to 15 seconds, without a retry.
    const response = object(await client.call('account/read', { refreshToken: false }));
    if (typeof response.requiresOpenaiAuth === 'boolean' && 'account' in response) {
      const account = response.account === null ? null : object(response.account);
      if (account === null || (typeof account.type === 'string' && account.type.length > 0))
        state = !response.requiresOpenaiAuth
          ? 'not-required'
          : account === null
            ? 'required'
            : 'configured';
    }
  } catch {
    // Unsupported hosts, malformed data and failed/expired observations remain
    // unknown. Do not retain account details or native error text. A successful
    // account read is configuration evidence, never model readiness or authority.
  }
  return { state, checkedAt: new Date().toISOString() };
}

// Connection permission belongs to this local server session. Never persist an
// endpoint in project configuration or discover one from ambient host state.
export async function reviewHostConnection(
  root: string,
  options: {
    allowSetup?: boolean;
    allowLocalStart?: boolean;
    startLocalHost?: typeof startCodexHost;
    socket?: string;
    allowCreate?: boolean;
    lifecycle?: () => { state: 'running' | 'stopped'; issue: string | null };
  } = {},
) {
  let turns = await reviewHostTurns(root, options.socket, options.allowCreate);
  let goals = await reviewHostGoals(root, options.socket, options.allowCreate);
  let allowCreate = options.allowCreate === true;
  let latest: HostConnectionAttempt | null = null;
  let authentication: HostAuthentication = { state: 'unknown', checkedAt: null };
  const instanceId = randomUUID();
  // Keep exact connection outcomes for this owner lifetime. A later tab's
  // diagnostic must not erase the receipt needed after a lost response.
  const attempts = new Map<string, HostConnectionAttempt>();
  let busy = false;
  let stopping = false;
  let localHost: Awaited<ReturnType<typeof startCodexHost>> | undefined;
  let localAttempt: HostLocalStartAttempt | null = null;
  // Retain every local request ID for this server lifetime. Evicting an ID would
  // allow a lost response to launch another process on a later retry.
  const localAttempts = new Map<string, HostLocalStartAttempt>();
  let pendingWork: Promise<void> | undefined;
  let stopPromise: Promise<void> | undefined;

  const localProcess = () => localHost?.status() ?? options.lifecycle?.();
  const enabled = () => !!turns.endpoint && localProcess()?.state !== 'stopped';

  function status() {
    const argv = [
      process.execPath,
      fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url)),
      'workbench',
      '--root',
      root,
      '--with-codex',
    ];
    const localLaunchCommand =
      process.platform === 'win32' ||
      argv.some((value) => /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value))
        ? null
        : argv.map((value) => "'" + value.replaceAll("'", "'\"'\"'") + "'").join(' ');
    return {
      instanceId,
      connectionAttempts: [...attempts.values()].map((attempt) => structuredClone(attempt)),
      connectionLimitReached: attempts.size >= 32,
      allowSetup: options.allowSetup === true,
      allowLocalStart: options.allowLocalStart === true && process.platform !== 'win32',
      localInstallation: inspectInstalledCodex(),
      localAttempts: [...localAttempts.values()].map((attempt) => structuredClone(attempt)),
      localStartLimitReached: localAttempts.size >= 32,
      localAttempt: localAttempt ? structuredClone(localAttempt) : null,
      enabled: enabled(),
      allowCreate: enabled() && allowCreate,
      endpoint: turns.endpoint?.path ?? null,
      executionLifetime: localProcess() ? 'local-process' : 'external-host',
      attempt: latest ? structuredClone(latest) : null,
      authentication: { ...authentication },
      ...(localProcess() ? { localProcess: localProcess() } : {}),
      localLaunchCommand,
    };
  }

  async function checkedEndpoint(socket: string, existing?: typeof turns.endpoint) {
    const identity = existing ?? (await socketIdentity(socket));
    const client = await CodexSocket.connect(identity);
    try {
      if (stopping) throw new Error('Workbench stopped during the connection check');
      const checked = await checkedAuthentication(client);
      if (canonical(await socketIdentity(socket)) !== canonical(identity))
        throw new Error('Native socket identity changed during the connection check');
      return { identity, authentication: checked };
    } finally {
      client.close();
    }
  }

  async function connect(value: unknown) {
    const input = hostConnectionInputSchema.parse(value);
    if (input.expectedInstanceId !== undefined && input.expectedInstanceId !== instanceId)
      throw new Error('The connection owner changed; the original request was not retried');
    const retained = attempts.get(input.id);
    if (retained) {
      if (canonical(retained.input) !== canonical(input))
        throw new Error('Connection request ID already exists with different input');
      return { ...status(), attempt: structuredClone(retained) };
    }
    if (attempts.size >= 32)
      return {
        ...status(),
        connectionRefusal: {
          id: input.id,
          state: 'not-started' as const,
          issue: 'Connection check limit reached; inspect retained attempts and restart explicitly',
        },
      };
    const existing = turns.endpoint;
    const refusal = stopping
      ? 'Workbench is stopping; no connection was started'
      : busy
        ? 'Another connection check is in progress; read its status first'
        : existing
          ? input.socket !== existing.path || input.allowCreate !== allowCreate
            ? 'Restart the workbench to change the configured endpoint or its permissions'
            : null
          : !options.allowSetup
            ? 'Visual AI connection setup is disabled'
            : null;
    if (refusal) {
      const now = new Date().toISOString();
      const attempt: HostConnectionAttempt = {
        input,
        state: 'failed',
        startedAt: now,
        finishedAt: now,
        issue: refusal,
      };
      attempts.set(input.id, attempt);
      if (latest?.state !== 'checking') latest = attempt;
      throw new Error(refusal);
    }

    const attempt: HostConnectionAttempt = {
      input,
      state: 'checking',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      issue: null,
    };
    attempts.set(input.id, attempt);
    latest = attempt;
    authentication = { state: 'unknown', checkedAt: null };
    busy = true;
    const work = (async () => {
      let candidate: typeof turns | undefined;
      let candidateGoals: typeof goals | undefined;
      try {
        const checked = await checkedEndpoint(input.socket, existing);
        if (stopping) throw new Error('Workbench stopped during the connection check');
        if (!existing) {
          candidate = await reviewHostTurns(root, input.socket, input.allowCreate);
          candidateGoals = await reviewHostGoals(root, input.socket, input.allowCreate);
          if (
            canonical(candidate.endpoint) !== canonical(checked.identity) ||
            canonical(candidateGoals.endpoint) !== canonical(checked.identity)
          )
            throw new Error('Native socket identity changed before connection setup');
          if (stopping) throw new Error('Workbench stopped during connection setup');
          await turns.stop();
          await goals.detach();
          if (stopping) throw new Error('Workbench stopped during connection setup');
          turns = candidate;
          goals = candidateGoals;
          candidate = undefined;
          candidateGoals = undefined;
          allowCreate = input.allowCreate;
        }
        authentication = checked.authentication;
        attempt.state = 'checked';
      } catch (error) {
        attempt.state = 'failed';
        attempt.issue = error instanceof Error ? error.message : String(error);
      } finally {
        try {
          try {
            await candidate?.stop();
          } finally {
            await candidateGoals?.detach();
          }
        } finally {
          attempt.finishedAt = new Date().toISOString();
          busy = false;
        }
      }
    })();
    pendingWork = work;
    await work;
    return { ...status(), attempt: structuredClone(attempt) };
  }

  async function startLocal(value: unknown) {
    const input = hostLocalStartInputSchema.parse(value);
    if (input.expectedInstanceId !== undefined && input.expectedInstanceId !== instanceId)
      throw new Error('The connection owner changed; no local process was started');
    const retained = localAttempts.get(input.id);
    if (retained) return { ...status(), localAttempt: structuredClone(retained) };
    if (!options.allowLocalStart || process.platform === 'win32')
      throw new Error('Local AI startup is disabled');
    if (localAttempts.size >= 32) {
      // The gate remains closed for this manager lifetime. The complete retained
      // list proves an absent ID never reserved or started a process, including
      // when this exact refusal response was lost.
      const localRefusal: HostLocalStartRefusal = {
        id: input.id,
        state: 'not-started',
        issue:
          'Local startup attempt limit reached; inspect retained attempts and restart explicitly',
      };
      return { ...status(), localRefusal };
    }
    const issue = stopping
      ? 'Workbench is stopping; no local host was started'
      : busy
        ? 'Another connection check is in progress; read its status first'
        : turns.endpoint || localHost
          ? 'An AI connection already exists; inspect it instead of starting another'
          : null;
    const now = new Date().toISOString();
    const attempt: HostLocalStartAttempt = {
      id: input.id,
      state: issue ? 'failed' : 'starting',
      startedAt: now,
      finishedAt: issue ? now : null,
      issue,
    };
    localAttempts.set(input.id, attempt);
    // A second tab's refusal must not hide the launch currently in progress.
    if (localAttempt?.state !== 'starting') localAttempt = attempt;
    // These refusals are exact known-not-started records. Do not enter launch
    // cleanup: any existing local handle belongs to the earlier operation.
    if (issue) return { ...status(), localAttempt: structuredClone(attempt) };
    authentication = { state: 'unknown', checkedAt: null };
    busy = true;
    const work = (async () => {
      let candidate: typeof turns | undefined;
      let candidateGoals: typeof goals | undefined;
      try {
        localHost = await (options.startLocalHost ?? startCodexHost)();
        if (stopping) throw new Error('Workbench stopped during local AI startup');
        const checked = await checkedEndpoint(localHost.socket);
        if (stopping) throw new Error('Workbench stopped during local AI startup');
        if (localHost.status().state !== 'running')
          throw new Error('The local AI process stopped before connection setup');
        candidate = await reviewHostTurns(root, localHost.socket, true);
        candidateGoals = await reviewHostGoals(root, localHost.socket, true);
        if (
          canonical(candidate.endpoint) !== canonical(checked.identity) ||
          canonical(candidateGoals.endpoint) !== canonical(checked.identity)
        )
          throw new Error('Native socket identity changed before local connection setup');
        if (stopping) throw new Error('Workbench stopped during local AI startup');
        await turns.stop();
        await goals.detach();
        if (stopping) throw new Error('Workbench stopped during local AI startup');
        if (localHost.status().state !== 'running')
          throw new Error('The local AI process stopped before connection setup');
        turns = candidate;
        goals = candidateGoals;
        candidate = undefined;
        candidateGoals = undefined;
        allowCreate = true;
        authentication = checked.authentication;
        attempt.state = 'connected';
      } catch (error) {
        attempt.state = 'failed';
        attempt.issue = error instanceof Error ? error.message : String(error);
        try {
          await localHost?.stop();
          localHost = undefined;
        } catch (cleanupError) {
          // Keep ownership when shutdown cannot be verified. A later stop still
          // owns this handle; another start must never replace it.
          attempt.issue +=
            '; local process cleanup failed: ' +
            (cleanupError instanceof Error ? cleanupError.message : String(cleanupError));
        }
      } finally {
        try {
          try {
            await candidate?.stop();
          } finally {
            await candidateGoals?.detach();
          }
        } finally {
          attempt.finishedAt = new Date().toISOString();
          busy = false;
        }
      }
    })();
    pendingWork = work;
    await work;
    return { ...status(), localAttempt: structuredClone(attempt) };
  }

  function stop() {
    if (!stopPromise) {
      stopping = true;
      stopPromise = (async () => {
        try {
          await pendingWork;
        } finally {
          try {
            await turns.stop();
          } finally {
            try {
              await goals.detach();
            } finally {
              await localHost?.stop();
            }
          }
        }
      })();
    }
    return stopPromise;
  }

  return {
    status,
    connect,
    startLocal,
    stop,
    get turns() {
      return turns;
    },
    get goals() {
      return goals;
    },
    get enabled() {
      return enabled();
    },
    get ownsLocalHost() {
      return !!localHost;
    },
    get allowCreate() {
      return enabled() && allowCreate;
    },
  };
}
