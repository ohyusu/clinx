import { randomUUID } from 'node:crypto';
import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import { boundedPath, canonical, makePrivateDir, readBounded, sha256, writeNew } from './files.js';
import { openWorkspace } from './workspace.js';
import { taskPath } from './task.js';
import { selectedVerificationContext } from './verification-context.js';
import { selectVerificationWork, verificationWork } from './work-verification.js';
import {
  confirmCandidateSelection,
  previewBoundChecks,
  verify,
  type VerifyControls,
} from './verify.js';
import {
  receiptSchema,
  reviewExecutionInputSchema,
  reviewExecutionRequestSchema,
  reviewExecutionResultSchema,
  type ReviewExecutionIndex,
} from './schema.js';

const operationPath = (task: string, id: string) => {
  taskPath(task);
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))
    throw new Error('Invalid operation ID');
  return `.clinx/review-operations/${task}/${id}`;
};
async function record(root: string, path: string) {
  return parseRecord(await readBounded(await boundedPath(root, path), 256 * 1024));
}
function parseRecord(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Invalid operation JSON; inspect the local record');
  }
}
async function metadata(taskId: string, id: string, read: (path: string) => Promise<unknown>) {
  const path = operationPath(taskId, id);
  const request = reviewExecutionRequestSchema.parse(await read(`${path}/request.json`));
  if (request.taskId !== taskId || request.input.id !== id)
    throw new Error('Operation request identity mismatch');
  if (request.input.scenario !== request.scenario?.id)
    throw new Error('Operation scenario identity mismatch');
  if (request.input.verification && request.input.verification.claim !== request.input.claim)
    throw new Error('Operation recheck scope identity mismatch');
  let result = null;
  try {
    result = reviewExecutionResultSchema.parse(await read(`${path}/result.json`));
    if (result.taskId !== taskId || result.id !== id)
      throw new Error('Operation result identity mismatch');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return { request, result };
}
type Progress = Parameters<NonNullable<VerifyControls['onProgress']>>[0];
/** Rechecking keeps an explicitly selected baseline while previewing current commands. */
export async function previewReviewExecution(
  root: string,
  taskId: string,
  claim?: string,
  scenario?: string,
  verification?: unknown,
  work?: unknown,
  candidate?: unknown,
) {
  const selected =
    verification === undefined
      ? undefined
      : await selectedVerificationContext(root, taskId, verification);
  const preview = await previewBoundChecks(
    await openWorkspace(root),
    taskId,
    claim ?? selected?.selection.claim,
    scenario,
  );
  if (selected && selected.selection.claim !== preview.plan.claim)
    throw new Error('Recheck scope does not match the selected original verification');
  const selectedWork =
    work === undefined ? undefined : await verificationWork(root, taskId, work, preview.taskDigest);
  // Rechecking a pinned receipt keeps its declared target unless the caller
  // explicitly selects another one. Never infer a successor by time or work ID.
  const target = candidate === undefined ? selected?.recorded.candidate?.selection : candidate;
  const selectedCandidate =
    target === undefined
      ? undefined
      : (await confirmCandidateSelection(root, taskId, target)).selection;
  return {
    ...preview,
    ...(selected ? { verification: selected } : {}),
    ...(selectedWork ? { work: selectedWork.selection } : {}),
    ...(selectedCandidate ? { candidate: selectedCandidate } : {}),
    ...(selected || selectedWork || selectedCandidate
      ? {
          boundDigest: preview.digest,
          digest: sha256(
            canonical({
              plan: preview.digest,
              ...(selected ? { verification: selected.selection } : {}),
              ...(selectedWork ? { work: selectedWork.selection } : {}),
              ...(selectedCandidate ? { candidate: selectedCandidate } : {}),
            }),
          ),
        }
      : {}),
  };
}

export function reviewExecutions(root: string) {
  // One operation per server; the workspace writer lock also coordinates other CLIs.
  let active:
    | {
        taskId: string;
        id: string;
        controller: AbortController;
        progress: Progress | null;
        done: Promise<void>;
        requestDigest: string;
      }
    | undefined;
  let starting = false,
    stopping = false;
  async function inspect(taskId: string, id: string) {
    // Freeze local ownership before reading the terminal file. Publication may
    // finish during that read; its earlier absence must not become an unknown.
    const observed = active;
    const { request, result } = await metadata(taskId, id, (path) => record(root, path));
    const owned =
      active?.id === id &&
      active.taskId === taskId &&
      active.requestDigest === sha256(canonical(request))
        ? active
        : undefined;
    const progressing =
      owned ??
      (!result &&
      observed?.id === id &&
      observed.taskId === taskId &&
      observed.requestDigest === sha256(canonical(request))
        ? observed
        : undefined);
    const receipt = `.clinx/runs/${request.runId}/receipt.json`;
    let checks = null,
      receiptDigest = null,
      receiptIssue = null;
    try {
      const bytes = await readBounded(await boundedPath(root, receipt));
      const saved = receiptSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (
        saved.runId !== request.runId ||
        saved.claim !== request.input.claim ||
        saved.taskDigest !== request.taskDigest ||
        canonical(saved.candidate?.selection ?? null) !==
          canonical(request.input.candidate ?? null) ||
        canonical(saved.definition) !== canonical(request.definition)
      )
        throw new Error('Operation receipt identity mismatch');
      // Recorded execution only. Current applicability/verdict belongs to delivery/reconcile.
      checks = saved.checks.map(
        ({ id, execution, observation, reason, exitCode, signal, summary }) => ({
          id,
          execution,
          observation,
          reason,
          exitCode,
          signal,
          summary,
        }),
      );
      receiptDigest = sha256(bytes);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') receiptIssue = String(error);
    }
    return {
      request,
      requestDigest: sha256(canonical(request)),
      result,
      state: progressing
        ? progressing.controller.signal.aborted
          ? 'cancelling'
          : (progressing.progress?.phase ?? 'starting')
        : (result?.state ?? 'unknown'),
      cancellable: Boolean(owned && !owned.controller.signal.aborted),
      progress: owned?.progress ?? null,
      receipt,
      receiptAvailable: checks !== null,
      receiptDigest,
      receiptIssue,
      checks,
      note: 'Operation completion is not claim acceptance. Unknown means this server cannot establish execution state; inspect effects and receipt before any new operation. Cancellation cannot roll back effects or guarantee escaped descendants stopped.',
    };
  }
  async function list(taskId: string): Promise<ReviewExecutionIndex> {
    taskPath(taskId);
    const index: ReviewExecutionIndex = {
      records: [],
      issues: [],
      inspected: 0,
      truncated: false,
      observedAt: new Date().toISOString(),
      receiptIntegrity: 'not-checked',
      applicability: 'not-checked',
    };
    const folder = `.clinx/review-operations/${taskId}`;
    let remaining = 4 * 1024 * 1024;
    const read = async (path: string) => {
      const bytes = await readBounded(await boundedPath(root, path), 256 * 1024);
      remaining -= bytes.length;
      return parseRecord(bytes);
    };
    try {
      const directory = await opendir(await boundedPath(root, folder));
      for await (const entry of directory) {
        if (index.inspected === 64 || remaining < 2 * 256 * 1024) {
          index.truncated = true;
          break;
        }
        index.inspected++;
        try {
          if (!entry.isDirectory()) throw new Error('Operation entry is not a regular directory');
          const { request, result } = await metadata(taskId, entry.name, read);
          const owned =
            active?.taskId === taskId &&
            active.id === entry.name &&
            active.requestDigest === sha256(canonical(request))
              ? active
              : undefined;
          index.records.push({
            id: entry.name,
            claim: request.input.claim,
            scenario: request.input.scenario ?? null,
            runId: request.runId,
            createdAt: request.createdAt,
            state: owned
              ? owned.controller.signal.aborted
                ? 'cancelling'
                : (owned.progress?.phase ?? 'starting')
              : (result?.state ?? 'unknown'),
            observation: owned ? 'live' : 'recorded',
            ...(request.input.work ? { work: request.input.work } : {}),
          });
        } catch (error) {
          index.issues.push({ path: entry.name, error: String(error).slice(0, 2048) });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        index.issues.push({ path: folder, error: String(error).slice(0, 2048) });
    }
    index.records.sort((a, b) =>
      a.createdAt > b.createdAt
        ? -1
        : a.createdAt < b.createdAt
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    );
    return index;
  }
  async function start(
    taskId: string,
    value: unknown,
    controls: { signal?: AbortSignal; beforeRun?: () => Promise<void> } = {},
  ) {
    const input = reviewExecutionInputSchema.parse(value),
      path = operationPath(taskId, input.id);
    // Resolve a known operation before permitting another execution, including after restart.
    try {
      const existing = await inspect(taskId, input.id);
      if (canonical(existing.request.input) !== canonical(input))
        throw new Error('Operation ID already exists with different input');
      return existing;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (stopping || active || starting)
      throw new Error(
        'Another operation is active or starting; inspect it before starting another',
      );
    starting = true;
    try {
      const workspace = await openWorkspace(root);
      if (controls.signal?.aborted) throw new Error('Execution cancelled before start');
      const preview = await previewReviewExecution(
        root,
        taskId,
        input.claim,
        input.scenario,
        input.verification,
        input.work,
        input.candidate,
      );
      if (canonical(preview.candidate ?? null) !== canonical(input.candidate ?? null))
        throw new Error('The reviewed execution requires its exact candidate selection');
      if (preview.digest !== input.expectedDigest)
        throw new Error(
          'Execution plan or declared inputs changed since inspection; preview again',
        );
      if (input.work) await verificationWork(root, taskId, input.work, preview.taskDigest);
      if (
        !input.allowExternal &&
        preview.plan.checks.some((check) => check.sideEffects === 'external')
      )
        throw new Error(
          'External checks require explicit task-specific authority and external execution selection',
        );
      if (stopping) throw new Error('Review server is stopping');
      if (controls.signal?.aborted) throw new Error('Execution cancelled before start');
      const request = reviewExecutionRequestSchema.parse({
        version: 1,
        taskId,
        input,
        runId: randomUUID(),
        createdAt: new Date().toISOString(),
        taskDigest: preview.taskDigest,
        definition: { sources: preview.plan.sources, checks: preview.plan.checks },
        directories: preview.directories,
        ...(preview.plan.selectedScenario
          ? { scenario: preview.plan.selectedScenario.declaration }
          : {}),
      });
      const requestBytes = JSON.stringify(request, null, 2) + '\n';
      if (Buffer.byteLength(requestBytes) > 256 * 1024)
        throw new Error(
          'Operation plan exceeds the 256 KiB record budget; narrow the reviewed claim',
        );
      const directory = await makePrivateDir(root, path);
      try {
        await writeNew(join(directory, 'request.json'), requestBytes);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          const existing = await inspect(taskId, input.id);
          if (canonical(existing.request.input) !== canonical(input))
            throw new Error('Operation ID already exists with different input');
          return existing;
        }
        throw error;
      }
      const operation = {
        taskId,
        id: input.id,
        controller: new AbortController(),
        progress: null as Progress | null,
        done: Promise.resolve(),
        requestDigest: sha256(canonical(request)),
      };
      const cancelSelected = () => operation.controller.abort();
      controls.signal?.addEventListener('abort', cancelSelected, { once: true });
      if (controls.signal?.aborted) cancelSelected();
      active = operation;
      operation.done = (async () => {
        let state: 'finished' | 'not-started' | 'unknown' = 'finished',
          error: string | null = null;
        try {
          if (input.verification)
            await selectedVerificationContext(root, taskId, input.verification);
          await verify(workspace, taskId, input.claim, input.allowExternal, {
            expectedDigest: preview.boundDigest ?? input.expectedDigest,
            ...(input.scenario ? { scenario: input.scenario } : {}),
            signal: operation.controller.signal,
            runId: request.runId,
            handleSignals: false,
            ...(controls.beforeRun ? { beforeRun: controls.beforeRun } : {}),
            ...(input.work ? { work: input.work } : {}),
            ...(input.candidate ? { candidate: input.candidate } : {}),
            onProgress: (progress) => {
              operation.progress = progress;
            },
          });
        } catch (failure) {
          state = operation.progress ? 'unknown' : 'not-started';
          error = String(failure).slice(0, 8192);
        }
        try {
          const result = reviewExecutionResultSchema.parse({
            version: 1,
            id: input.id,
            taskId,
            finishedAt: new Date().toISOString(),
            state,
            error,
          });
          await writeNew(join(directory, 'result.json'), JSON.stringify(result, null, 2) + '\n');
        } catch {
          /* A missing terminal record stays unknown after live ownership ends. Never retry execution. */
        } finally {
          controls.signal?.removeEventListener('abort', cancelSelected);
          if (active === operation) active = undefined;
        }
      })();
      return inspect(taskId, input.id);
    } finally {
      starting = false;
    }
  }
  async function cancel(taskId: string, id: string) {
    operationPath(taskId, id);
    if (active?.id === id && active.taskId === taskId) active.controller.abort();
    return inspect(taskId, id);
  }
  async function stop() {
    stopping = true;
    while (starting) await new Promise((resolve) => setTimeout(resolve, 10));
    active?.controller.abort();
    await active?.done;
  }
  async function wait(taskId: string, id: string) {
    if (active?.taskId === taskId && active.id === id) await active.done;
    return inspect(taskId, id);
  }
  return { start, inspect, list, cancel, stop, wait };
}

/** The CLI waits for the same recorded execution used by the workbench. */
export async function verifyFromWork(
  root: string,
  task: string,
  workId: string,
  claim?: string,
  allowExternal = false,
  candidate?: unknown,
) {
  const selected = await selectVerificationWork(root, task, workId);
  const scenario = selected.record.request.input.scenario;
  const preview = await previewReviewExecution(
    root,
    task,
    claim,
    scenario,
    undefined,
    selected.selection,
    candidate,
  );
  const executions = reviewExecutions(root),
    id = randomUUID();
  const interrupt = () => {
    void executions.stop();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    await executions.start(task, {
      id,
      claim: preview.plan.claim,
      expectedDigest: preview.digest,
      allowExternal,
      ...(scenario ? { scenario } : {}),
      work: selected.selection,
      ...(preview.candidate ? { candidate: preview.candidate } : {}),
    });
    const record = await executions.wait(task, id);
    if (!record.receiptAvailable)
      throw new Error(
        'Associated check attempt has no readable receipt; inspect execution ' +
          id +
          ': ' +
          (record.result?.error ?? 'result unknown'),
      );
    const { reconcile } = await import('./verify.js');
    return {
      receipt: record.receipt,
      verdict: await reconcile(
        await openWorkspace(root),
        task,
        record.receipt,
        record.request.input.claim,
      ),
      execution: id,
      work: selected.selection,
    };
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    await executions.stop();
  }
}
