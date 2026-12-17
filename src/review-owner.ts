import { realpath } from 'node:fs/promises';
import { startCodexHost } from './codex-host.js';
import { delivery } from './delivery.js';
import { investigationDelegations } from './investigation-delegation.js';
import { requirementInquiries } from './requirement-inquiry.js';
import { feedbackRepairs } from './feedback-repair.js';
import { deliveryDelegations } from './delivery-delegation.js';
import { canonical } from './files.js';
import { reviewExecutions } from './review-execution.js';
import { reviewHostConnection } from './review-host-connection.js';
import { listTasks } from './task.js';

export interface ReviewOptions {
  receipt?: string;
  claim?: string;
  locale?: 'en' | 'zh-CN';
  port?: number;
  allowFeedback?: boolean;
  allowTeamWrites?: boolean;
  allowAttachments?: boolean;
  allowHostSetup?: boolean;
  allowLocalHostStart?: boolean;
  allowHostRead?: boolean;
  claudeSdk?: string;
  allowHostTurns?: boolean;
  allowHostCreate?: boolean;
  codexSocket?: string;
  withCodex?: boolean;
  allowTaskWrites?: boolean;
  allowChecks?: boolean;
  allowWorkspaceSetup?: boolean;
  allowSourceRegistration?: boolean;
  allowSourceRelocation?: boolean;
  allowCheckWrites?: boolean;
}

const owners = new WeakSet<object>();

function optionsSnapshot(options: ReviewOptions): Readonly<ReviewOptions> {
  return Object.freeze({
    ...(options.receipt === undefined ? {} : { receipt: options.receipt }),
    ...(options.claim === undefined ? {} : { claim: options.claim }),
    ...(options.locale === undefined ? {} : { locale: options.locale }),
    ...(options.port === undefined ? {} : { port: options.port }),
    allowFeedback: options.allowFeedback ?? false,
    allowTeamWrites: options.allowTeamWrites ?? false,
    allowAttachments: options.allowAttachments ?? false,
    allowHostSetup: options.allowHostSetup ?? false,
    allowLocalHostStart: options.allowLocalHostStart ?? false,
    allowHostRead: options.allowHostRead ?? false,
    allowHostTurns: options.allowHostTurns ?? false,
    allowHostCreate: options.allowHostCreate ?? false,
    ...(options.codexSocket === undefined ? {} : { codexSocket: options.codexSocket }),
    withCodex: options.withCodex ?? false,
    allowTaskWrites: options.allowTaskWrites ?? false,
    allowChecks: options.allowChecks ?? false,
    allowWorkspaceSetup: options.allowWorkspaceSetup ?? false,
    allowSourceRegistration: options.allowSourceRegistration ?? false,
    allowSourceRelocation: options.allowSourceRelocation ?? false,
    allowCheckWrites: options.allowCheckWrites ?? false,
  });
}

function binding(options: Readonly<ReviewOptions>) {
  const { locale: _locale, port: _port, ...bound } = options;
  return canonical(bound);
}

function validate(id: string | undefined, options: Readonly<ReviewOptions>) {
  if (id !== undefined && options.allowSourceRegistration)
    throw new Error('Source registration requires workspace browsing without a task ID');
  if (id !== undefined && options.allowSourceRelocation)
    throw new Error('Source relocation requires workspace browsing without a task ID');
  if (id !== undefined && options.allowCheckWrites)
    throw new Error('Check registration requires workspace browsing without a task ID');
  if (id !== undefined && options.allowWorkspaceSetup)
    throw new Error('Workspace setup requires workspace browsing without a task ID');
  if (options.withCodex && options.codexSocket !== undefined)
    throw new Error('Choose --with-codex or --codex-socket PATH, not both');
  if (!!options.allowHostTurns !== (options.codexSocket !== undefined || !!options.withCodex))
    throw new Error('Use --allow-host-turns and --codex-socket PATH together');
  if (options.allowHostCreate && !options.allowHostTurns)
    throw new Error('--allow-host-create requires --allow-host-turns and --codex-socket PATH');
  const port = options.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port must be 0–65535');
  if (id === undefined && (options.receipt !== undefined || options.claim !== undefined))
    throw new Error('Select a task ID for receipts or claims');
}

function throwFailures(failures: unknown[], message: string) {
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, message);
}

/** The owner survives HTTP replacement, but not process exit. It adopts no other process. */
export async function createReviewOwner(root: string, id?: string, options: ReviewOptions = {}) {
  const initial = optionsSnapshot(options);
  validate(id, initial);
  root = await realpath(root);
  const selection = {
    ...(initial.receipt === undefined ? {} : { receipt: initial.receipt }),
    ...(initial.claim === undefined ? {} : { claim: initial.claim }),
  };
  if (id === undefined) await listTasks(root, { limit: 1 });
  else await delivery(root, id, selection);

  const ownedHost = initial.withCodex ? await startCodexHost() : undefined;
  let hostConnection: Awaited<ReturnType<typeof reviewHostConnection>>;
  try {
    hostConnection = await reviewHostConnection(root, {
      allowSetup: initial.allowHostSetup ?? false,
      allowLocalStart: initial.allowLocalHostStart ?? false,
      ...(ownedHost
        ? { socket: ownedHost.socket, lifecycle: ownedHost.status }
        : initial.codexSocket === undefined
          ? {}
          : { socket: initial.codexSocket }),
      allowCreate: initial.allowHostCreate ?? false,
    });
  } catch (error) {
    const failures = [error];
    try {
      await ownedHost?.stop();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    throwFailures(failures, 'Review owner initialization and owned host cleanup failed');
    throw error;
  }
  const executions = reviewExecutions(root);
  const investigations = investigationDelegations(root, {
    turns: () => hostConnection.turns,
    enabled: () => hostConnection.enabled,
  });
  const inquiries = requirementInquiries(
    root,
    {
      turns: () => hostConnection.turns,
      enabled: () => hostConnection.enabled,
    },
    investigations,
  );
  const repairs = feedbackRepairs(
    root,
    {
      turns: () => hostConnection.turns,
      enabled: () => hostConnection.enabled,
    },
    {
      enabled: () => initial.allowChecks === true && !stopping,
      executions: () => executions,
    },
  );
  const deliveries = deliveryDelegations(root, {
    turns: () => hostConnection.turns,
    goals: () => hostConnection.goals,
    enabled: () => hostConnection.enabled && !stopping,
    taskWrites: () => initial.allowTaskWrites === true && !stopping,
  });
  const initialBinding = binding(initial);
  let stopping = false;
  let state: 'running' | 'stopping' | 'stopped' = 'running';
  let active = 0;
  let activeSavedReads = 0;
  let activeProductReads = 0;
  const idleWaiters = new Set<() => void>();
  const leases = new Set<{ close: () => Promise<void> }>();

  let finish!: () => void;
  let fail!: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // Both stop() and closed remain observable without an unhandled duplicate rejection.
  void closed.catch(() => {});
  let stopPromise: Promise<void> | undefined;

  function reserveLease() {
    let released = false;
    let registered = false;
    let closeCallback: (() => Promise<void>) | undefined;
    let startupFinished!: () => void;
    const startup = new Promise<void>((resolve) => {
      startupFinished = resolve;
    });
    const retained = {
      async close() {
        // A listener may still be starting when owner.stop() is requested.
        // Its caller must either register the close/drain callback or release.
        await startup;
        if (!released) await closeCallback?.();
      },
    };
    leases.add(retained);
    return Object.freeze({
      admit(savedReading: boolean, productReading = false): (() => void) | null {
        if (
          released ||
          stopping ||
          (productReading
            ? activeProductReads >= 8
            : savedReading
              ? activeSavedReads >= 1
              : active >= 2)
        )
          return null;
        if (productReading) activeProductReads++;
        else if (savedReading) activeSavedReads++;
        else active++;
        let returned = false;
        return () => {
          if (returned) return;
          returned = true;
          if (productReading) activeProductReads--;
          else if (savedReading) activeSavedReads--;
          else active--;
          if (active === 0 && activeSavedReads === 0 && activeProductReads === 0) {
            for (const resolve of idleWaiters) resolve();
            idleWaiters.clear();
          }
        };
      },
      registerClose(callback: () => Promise<void>) {
        if (released) throw new Error('Review interface lease has already been released');
        if (registered) throw new Error('Review interface close callback is already registered');
        registered = true;
        closeCallback = callback;
        startupFinished();
      },
      release() {
        if (released) return;
        released = true;
        leases.delete(retained);
        startupFinished();
      },
    });
  }

  async function attach(
    requestedRoot: string,
    requestedId?: string,
    requestedOptions: ReviewOptions = {},
  ) {
    if (stopping) throw new Error('Review owner is stopping or stopped');
    // Reserve before the first await so final shutdown also owns an interface
    // whose canonical root is still being checked.
    const lease = reserveLease();
    try {
      const snapshot = optionsSnapshot(requestedOptions);
      validate(requestedId, snapshot);
      if (requestedId !== id || binding(snapshot) !== initialBinding)
        throw new Error('Review owner task, selection, permissions or native configuration differ');
      if ((await realpath(requestedRoot)) !== root)
        throw new Error('Review owner belongs to another workspace root');
      if (stopping) throw new Error('Review owner is stopping or stopped');
      return lease;
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  function stop() {
    if (!stopPromise) {
      stopping = true;
      state = 'stopping';
      stopPromise = (async () => {
        try {
          const failures: unknown[] = [];
          const interfaces = await Promise.allSettled([...leases].map((lease) => lease.close()));
          for (const result of interfaces)
            if (result.status === 'rejected') failures.push(result.reason);
          // A failed HTTP close callback must not tear down an admitted operation
          // while its request handler is still publishing or recovering its record.
          if (active || activeSavedReads || activeProductReads)
            await new Promise<void>((resolve) => idleWaiters.add(resolve));
          for (const close of [
            () => deliveries.stop(),
            () => repairs.stop(),
            () => inquiries.stop(),
            () => investigations.stop(),
            () => hostConnection.stop(),
            () => executions.stop(),
            () => ownedHost?.stop(),
          ]) {
            try {
              await close();
            } catch (error) {
              failures.push(error);
            }
          }
          throwFailures(failures, 'Review owner shutdown failed');
        } finally {
          // Terminal lifecycle state is not proof that failed cleanup succeeded;
          // stop()/closed retain every reported shutdown failure.
          state = 'stopped';
        }
      })();
      void stopPromise.then(finish, fail);
    }
    return stopPromise;
  }

  const owner = Object.freeze({
    root,
    id,
    options: initial,
    hostConnection,
    executions,
    investigations,
    inquiries,
    repairs,
    deliveries,
    get ownsCodexHost() {
      return !!ownedHost || hostConnection.ownsLocalHost;
    },
    get stopping() {
      return stopping;
    },
    get state() {
      return state;
    },
    attach,
    stop,
    closed,
  });
  owners.add(owner);
  return owner;
}

export type ReviewOwner = Awaited<ReturnType<typeof createReviewOwner>>;

export function isReviewOwner(value: unknown): value is ReviewOwner {
  return typeof value === 'object' && value !== null && owners.has(value);
}
