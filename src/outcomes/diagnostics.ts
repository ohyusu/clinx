import { z } from 'zod';
import { Fault } from '../identity.js';
import type { RunResult } from '../runner.js';
import type { contract } from './contract.js';

type ModeOf<T extends string> = T extends `${infer Mode} ID` ? Mode : T;
export type WorkerMode = ModeOf<(typeof contract.adapter.workerModes)[number]>;
type Operation =
  | 'npm pack'
  | 'npm install'
  | 'server startup'
  | 'server'
  | 'recurring consumer'
  | `worker ${WorkerMode}`
  | 'GET /api/state'
  | 'POST /api/book'
  | 'POST /api/cancel'
  | 'Chromium launch';

// Keep only runner-owned facts. In particular, never copy reason, stderr, argv or an exception
// message into the report. A timeout says nothing about the final state of a reservation.
export function execution(
  operation: Operation,
  budgetMs: number,
  started: number,
  result: RunResult | 'timed-out' | 'unknown',
) {
  const child = typeof result === 'object' ? result : undefined;
  return {
    operation,
    budgetMs,
    elapsedMs: Math.ceil(performance.now() - started),
    state: typeof result === 'string' ? result : result.state,
    exitCode: child?.exitCode ?? null,
    signal: child?.signal ?? null,
    outputBytes: child?.bytes ?? null,
  };
}

export type Execution = ReturnType<typeof execution>;
export class Unconfirmed extends Fault {
  constructor(readonly execution: Execution) {
    super(
      'UNCONFIRMED',
      `${execution.operation} returned ${execution.state} after ${execution.elapsedMs} ms (budget ${execution.budgetMs} ms). The observation is unconfirmed.`,
    );
  }
}

export function diagnose(error: unknown, phase: string, elapsedMs: number) {
  const fault = error instanceof Fault ? error : undefined;
  const invalid = error instanceof z.ZodError;
  const code = fault?.code ?? (invalid ? 'RESPONSE' : 'UNCONFIRMED');
  const kind: 'deadline' | 'unknown' | 'mismatch' =
    code === 'DEADLINE'
      ? 'deadline'
      : ['NOT_READY', 'UNCONFIRMED', 'SOURCE_CHANGED', 'COPY_CHANGED'].includes(code)
        ? 'unknown'
        : 'mismatch';
  return {
    phase,
    elapsedMs,
    code,
    kind,
    detail:
      fault?.message ??
      (invalid
        ? 'GET /api/state returned a document outside the exercise contract'
        : 'Check could not complete. Inspect the selected project and execution environment.'),
    ...(error instanceof Unconfirmed ? { execution: error.execution } : {}),
  };
}
