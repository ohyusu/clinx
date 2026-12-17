import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import {
  boundedPath,
  canonical,
  makePrivateDir,
  readBounded,
  readJson,
  sha256,
  sourceRoots,
  withLock,
  writeNew,
} from './files.js';
import {
  openWorkspace,
  fingerprintSources,
  taskSources,
  definitionDigest,
  verificationDefinition,
  digestDefinition,
  type Workspace,
} from './workspace.js';
import { readTask, readTaskDefinition, taskBinding } from './task.js';
import { version, evidenceProtocolVersion } from './version.js';
import { assessTests, runCheck } from './runner.js';
import { mergeJUnit, parseJUnit } from './junit.js';
import { verificationWork } from './work-verification.js';
import { readCandidate } from './experience-candidates.js';
import { assessCandidateCheckCapture, readCandidateObservation } from './candidate-observations.js';
import {
  receiptSchema,
  candidateVerificationSelectionSchema,
  type CandidateVerificationSelection,
  scenarioSchema,
  unique,
  validateDefinition,
  validateTask,
  type CheckReceipt,
  type Receipt,
  type TaskContract,
  type Verdict,
} from './schema.js';

function resolveClaim(task: TaskContract, requestedClaim?: string): string {
  if (!task.claims)
    throw new Error(
      'Task has no verification plan. Add reviewed claims and obligations with task revise before verification.',
    );
  return requestedClaim ?? task.defaultClaim;
}
function selected(task: TaskContract, claim: string) {
  if (!task.claims) throw new Error('Task has no verification plan');
  if (!task.claims.includes(claim)) throw new Error(`Unknown claim: ${claim}`);
  return task.obligations.filter((o) => o.claims.includes(claim));
}
function planChecks(
  p: Workspace,
  task: TaskContract,
  id: string,
  requestedClaim?: string,
  requestedScenario?: string,
) {
  const claim = resolveClaim(task, requestedClaim);
  const obligations = selected(task, claim);
  const ids = new Set(obligations.flatMap((o) => ('checks' in o ? o.checks : [])));
  const scenarioId =
    requestedScenario === undefined ? undefined : scenarioSchema.shape.id.parse(requestedScenario);
  const scenario =
    scenarioId === undefined ? undefined : task.scenarios?.find((s) => s.id === scenarioId);
  if (scenarioId !== undefined && !scenario)
    throw new Error(`Unknown execution scenario: ${scenarioId}`);
  const related = scenario ? obligations.filter((o) => scenario.obligations.includes(o.id)) : [];
  if (scenario && !related.length)
    throw new Error(
      'Selected claim has no conditions mapped to this scenario; review the acceptance plan',
    );
  const relatedChecks = new Set(related.flatMap((o) => ('checks' in o ? o.checks : [])));
  return {
    taskId: id,
    claim,
    obligations,
    sources: taskSources(p, task),
    checks: p.config.checks.filter((c) => ids.has(c.id)),
    ...(scenario
      ? {
          selectedScenario: {
            declaration: scenario,
            obligationIds: related.map((o) => o.id),
            outsideClaimObligationIds: scenario.obligations.filter(
              (id) => !related.some((o) => o.id === id),
            ),
            checkIds: [...relatedChecks],
            additionalCheckIds: [...ids].filter((id) => !relatedChecks.has(id)),
          },
        }
      : {}),
    warning:
      'Review argv, scripts they invoke, source scope, and side effects. --run executes trusted project commands with your OS permissions, not in a sandbox.',
  };
}
export async function previewChecks(p: Workspace, id: string, requestedClaim?: string) {
  p = await openWorkspace(p.root);
  const { task } = await readTask(p, id);
  return planChecks(p, task, id, requestedClaim);
}
async function boundPlan(
  taskDigest: string,
  plan: ReturnType<typeof planChecks>,
  roots: Map<string, string>,
  inputs: Awaited<ReturnType<typeof fingerprintSources>>,
) {
  const directories = [];
  for (const check of plan.checks)
    directories.push({
      check: check.id,
      cwd: await boundedPath(roots.get(check.source)!, check.cwd),
    });
  const binding = {
    taskDigest,
    plan,
    directories,
    sources: inputs.map((source) => ({ ...source, root: roots.get(source.id)! })),
  };
  return { ...binding, digest: sha256(canonical(binding)) };
}
export async function previewBoundChecks(
  p: Workspace,
  id: string,
  claim?: string,
  scenario?: string,
) {
  p = await openWorkspace(p.root);
  const { task, taskDigest } = await readTask(p, id);
  const plan = planChecks(p, task, id, claim, scenario);
  const roots = await sourceRoots(p.root, { ...p.config, sources: taskSources(p, task) });
  return boundPlan(taskDigest, plan, roots, await fingerprintSources(p, task));
}
// Explicit selection is checked against the immutable local originals. A
// mismatching or expired observation is still a valid diagnostic target;
// neither archive integrity nor this selection proves current runtime behavior.
export async function confirmCandidateSelection(root: string, task: string, value: unknown) {
  const selection = candidateVerificationSelectionSchema.parse(value);
  const candidate = await readCandidate(root, task, selection.id);
  if (
    candidate.state !== 'available' ||
    !candidate.manifest ||
    candidate.digest !== selection.digest
  )
    throw new Error('Selected verification candidate is unavailable or changed');
  let observation:
    | {
        manifest: NonNullable<Awaited<ReturnType<typeof readCandidateObservation>>['manifest']>;
        path: string;
        capture: Buffer;
      }
    | undefined;
  if (selection.observation) {
    const observed = await readCandidateObservation(root, task, selection.observation.id);
    if (
      observed.state !== 'available' ||
      !observed.manifest ||
      observed.digest !== selection.observation.digest ||
      observed.manifest.input.candidate.id !== selection.id ||
      observed.manifest.input.candidate.digest !== selection.digest
    )
      throw new Error(
        'Selected verification observation is unavailable, changed or belongs to another candidate',
      );
    const capture = await readBounded(
      await boundedPath(root, join(dirname(observed.path), observed.manifest.capture.path)),
    );
    if (sha256(capture) !== observed.manifest.capture.sha256)
      throw new Error('Selected observation capture changed');
    observation = {
      manifest: observed.manifest,
      path: await boundedPath(root, observed.path),
      capture,
    };
  }
  return {
    selection,
    manifest: candidate.manifest,
    path: await boundedPath(root, candidate.path),
    observation,
  };
}

export interface VerifyControls {
  // Owner-local authorization guard, after acquiring the workspace writer lock.
  // Callers must keep this read-only and must not acquire that lock again.
  beforeRun?: () => Promise<void>;
  work?: import('./schema.js').WorkVerificationSelection;
  candidate?: CandidateVerificationSelection;
  expectedDigest?: string;
  scenario?: string;
  signal?: AbortSignal;
  runId?: string;
  handleSignals?: boolean;
  onProgress?: (progress: {
    phase: 'running' | 'finishing';
    check: string | null;
    completed: number;
    total: number;
  }) => void;
}
export async function verify(
  p: Workspace,
  id: string,
  claim?: string,
  allowExternal = false,
  controls: VerifyControls = {},
) {
  p = await openWorkspace(p.root);
  if (process.platform === 'win32')
    throw new Error(
      'Execution currently supports macOS and Linux only; the methodology and Skill are platform independent',
    );
  return withLock(p.root, async () => {
    // Select the executable plan only after acquiring the writer lock. A preview is
    // advisory; a concurrent task revision must never leave execution using old argv
    // or an old side-effect classification.
    p = await openWorkspace(p.root);
    const { task, taskDigest } = await readTask(p, id);
    const plan = planChecks(p, task, id, claim, controls.scenario);
    if (!allowExternal && plan.checks.some((c) => c.sideEffects === 'external'))
      throw new Error(
        'External checks require task-specific authority and --allow-external; no commands were executed',
      );
    const roots = await sourceRoots(p.root, { ...p.config, sources: taskSources(p, task) });
    const before = await fingerprintSources(p, task);
    if (
      controls.expectedDigest !== undefined &&
      controls.expectedDigest !== (await boundPlan(taskDigest, plan, roots, before)).digest
    )
      throw new Error(
        'Execution plan or declared inputs changed since inspection; preview again. No commands were executed.',
      );
    if (controls.signal?.aborted)
      throw new Error('Execution cancelled before start; no commands were executed');
    if (controls.work) await verificationWork(p.root, id, controls.work, taskDigest);
    await controls.beforeRun?.();
    const candidate =
      controls.candidate === undefined
        ? undefined
        : await confirmCandidateSelection(p.root, id, controls.candidate);
    if (controls.signal?.aborted)
      throw new Error('Execution cancelled before start; no commands were executed');
    const runId = controls.runId ?? randomUUID();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(runId))
      throw new Error('Invalid verification run ID');
    const runDir = await makePrivateDir(p.root, `.clinx/runs/${runId}`);
    const receipt: Receipt = {
      version: 2,
      protocolVersion: evidenceProtocolVersion,
      clinxVersion: version,
      runId,
      startedAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
      trust: 'local-execution-not-attested',
      definitionDigest: definitionDigest(p, task, plan.checks),
      definition: verificationDefinition(p, task, plan.checks),
      taskDigest,
      claim: plan.claim,
      ...(candidate
        ? { candidate: { selection: candidate.selection, archiveState: 'unconfirmed' as const } }
        : {}),
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      sources: [],
      checks: [],
    };
    const controller = new AbortController();
    const interrupt = () => controller.abort();
    if (controls.handleSignals !== false) {
      process.on('SIGINT', interrupt);
      process.on('SIGTERM', interrupt);
    }
    controls.signal?.addEventListener('abort', interrupt, { once: true });
    if (controls.signal?.aborted) interrupt();
    const notify = (phase: 'running' | 'finishing', check: string | null) => {
      // Presentation failures must never alter execution or receipt publication.
      try {
        controls.onProgress?.({
          phase,
          check,
          completed: receipt.checks.length,
          total: plan.checks.length,
        });
      } catch {}
    };
    try {
      for (const check of plan.checks) {
        notify('running', check.id);
        const started = performance.now();
        try {
          receipt.checks.push(
            await runCheck(
              check,
              roots.get(check.source)!,
              runDir,
              controller.signal,
              candidate
                ? {
                    selection: candidate.selection,
                    candidateManifest: candidate.path,
                    ...(candidate.observation
                      ? { observationManifest: candidate.observation.path }
                      : {}),
                  }
                : undefined,
            ),
          );
        } catch (error) {
          receipt.checks.push({
            id: check.id,
            execution: 'unknown',
            exitCode: null,
            signal: null,
            durationMs: performance.now() - started,
            observation: 'inconclusive',
            reason: `Execution state could not be established: ${String(error)}. Inspect any effects before retrying.`,
            outputTruncated: false,
            summary: null,
            artifacts: [],
          });
        }
      }
      notify('finishing', null);
      // Preserve execution evidence even if an input disappears or becomes unreadable.
      // Null is unknown, never a fabricated successful snapshot.
      let after: Awaited<ReturnType<typeof fingerprintSources>> = [];
      try {
        after = await fingerprintSources(p, task);
      } catch {
        /* Reconciliation reports the current gap. */
      }
      receipt.sources = before.map((s) => ({
        id: s.id,
        before: s.digest,
        after: after.find((a) => a.id === s.id)?.digest ?? null,
        files: s.files,
      }));
      if (receipt.candidate) {
        try {
          await confirmCandidateSelection(p.root, id, receipt.candidate.selection);
          receipt.candidate.archiveState = 'unchanged';
        } catch {
          // Retain the actual execution, without asserting an intact target.
        }
      }
      receipt.finishedAt = new Date().toISOString();
      await writeNew(
        join(runDir, 'receipt.json'),
        `${JSON.stringify(receiptSchema.parse(receipt), null, 2)}\n`,
      );
    } finally {
      if (controls.handleSignals !== false) {
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', interrupt);
      }
      controls.signal?.removeEventListener('abort', interrupt);
    }
    const receiptPath = `.clinx/runs/${runId}/receipt.json`;
    return {
      receipt: receiptPath,
      verdict: await assessReceipt(p, id, receiptPath, plan.claim, receipt),
    };
  });
}
export async function reconcile(
  p: Workspace,
  id: string,
  receiptPath: string,
  requestedClaim?: string,
): Promise<Verdict> {
  return assessReceipt(p, id, receiptPath, requestedClaim);
}

// Only the owner of the actual execution can supply the freshly recorded receipt.
// Reading a saved record never renews an observation of mutable runtime state.
async function assessReceipt(
  p: Workspace,
  id: string,
  receiptPath: string,
  requestedClaim?: string,
  freshlyRecorded?: Receipt,
): Promise<Verdict> {
  // Callers may retain an old Workspace object across an execution or a long pause.
  p = await openWorkspace(p.root);
  const task = await readTaskDefinition(p, id);
  const claim = resolveClaim(task, requestedClaim);
  const obligations = selected(task, claim);
  const file = await boundedPath(p.root, receiptPath);
  const receipt = receiptSchema.parse(await readJson(file));
  unique(
    receipt.checks.map((c) => c.id),
    'receipt checks',
  );
  unique(
    receipt.sources.map((s) => s.id),
    'receipt sources',
  );
  const reasons: string[] = [];
  let taskDigest: string | null = null;
  try {
    validateTask(task, p.config);
    taskDigest = await taskBinding(p, task);
  } catch (error) {
    reasons.push(`Cannot establish task context inputs: ${String(error)}`);
  }
  const supportedProtocol = receipt.protocolVersion === evidenceProtocolVersion;
  if (!supportedProtocol) reasons.push('Unsupported evidence interpretation protocol');
  const ids = new Set(obligations.flatMap((o) => ('checks' in o ? o.checks : [])));
  const checks = p.config.checks.filter((c) => ids.has(c.id));
  if (receipt.definitionDigest !== definitionDigest(p, task, checks))
    reasons.push('Task source or selected check definitions differ from this run');
  let validDefinition = true;
  try {
    validateDefinition(receipt.definition);
    if (receipt.definitionDigest !== digestDefinition(receipt.definition))
      throw new Error('Saved verification definition digest mismatch');
    if (
      canonical(receipt.definition.checks.map((c) => c.id)) !==
      canonical(receipt.checks.map((c) => c.id))
    )
      throw new Error('Saved check definitions do not match execution records');
    if (
      canonical(receipt.definition.sources.map((s) => s.id).sort()) !==
      canonical(receipt.sources.map((s) => s.id).sort())
    )
      throw new Error('Saved source definitions do not match input records');
  } catch (error) {
    validDefinition = false;
    reasons.push(`Cannot interpret saved verification definition: ${String(error)}`);
  }
  if (receipt.taskDigest !== taskDigest)
    reasons.push('Contract or referenced design differs from this run');
  if (receipt.claim !== claim) reasons.push('Receipt was produced for a different claim');
  let current: Awaited<ReturnType<typeof fingerprintSources>> = [];
  let unknown =
    taskDigest === null ||
    !supportedProtocol ||
    !validDefinition ||
    receipt.sources.some((s) => s.after === null);
  let target: Awaited<ReturnType<typeof confirmCandidateSelection>> | undefined;
  if (receipt.candidate) {
    try {
      if (receipt.candidate.archiveState !== 'unchanged')
        throw new Error('Candidate archive was unconfirmed at execution completion');
      target = await confirmCandidateSelection(p.root, id, receipt.candidate.selection);
    } catch {
      unknown = true;
      reasons.push(
        'Selected candidate or observation archive could not be confirmed; original check results are retained.',
      );
    }
  }
  try {
    validateTask(task, p.config);
    current = await fingerprintSources(p, task);
  } catch (error) {
    unknown = true;
    reasons.push(`Cannot fingerprint current inputs: ${String(error)}`);
  }
  if (
    canonical(receipt.sources.map((s) => s.id).sort()) !==
    canonical(current.map((s) => s.id).sort())
  )
    reasons.push('Source set differs');
  for (const source of receipt.sources) {
    if (
      source.before !== source.after ||
      current.find((s) => s.id === source.id)?.digest !== source.after
    )
      reasons.push(`Source changed: ${source.id}`);
  }
  const observations = new Map<string, CheckReceipt['observation']>();
  const details = new Map<string, Verdict['checks'][number]>();
  for (const check of receipt.checks) {
    unique(
      check.artifacts.map((a) => a.path),
      'receipt artifact paths',
    );
    const contents = new Map<string, Buffer>();
    for (const artifact of check.artifacts) {
      try {
        const data = await readBounded(await boundedPath(dirname(file), artifact.path));
        if (sha256(data) !== artifact.sha256) reasons.push(`Artifact changed: ${artifact.path}`);
        contents.set(artifact.path, data);
      } catch {
        reasons.push(`Artifact unavailable: ${artifact.path}`);
      }
    }
    // Recompute observations from saved artifacts, not a mutable "pass" field.
    const definition =
      supportedProtocol && validDefinition
        ? receipt.definition.checks.find((c) => c.id === check.id)
        : undefined;
    let observed: CheckReceipt['observation'] = 'inconclusive';
    let reason =
      check.execution === 'completed'
        ? `Missing check definition or saved stdout/stderr: ${check.reason}`
        : `Execution ${check.execution}: ${check.reason}`;
    if (
      definition &&
      check.execution === 'completed' &&
      contents.has(`${check.id}.stdout`) &&
      contents.has(`${check.id}.stderr`)
    ) {
      if (check.exitCode !== 0 || check.signal !== null) {
        observed = 'fail';
        reason = `Command exited ${check.exitCode}, signal ${check.signal}; inspect saved stderr/stdout`;
      } else if (definition.result.format === 'exit-code') {
        observed = 'pass';
        reason = 'Command exited zero; no test or business assertion inferred';
      } else if (!(definition.result.from === 'stdout' && check.outputTruncated)) {
        try {
          const reports =
            definition.result.from === 'stdout'
              ? [`${check.id}.stdout`]
              : definition.result.paths.map((_, i) => `${check.id}.${i}.xml`);
          const summary = mergeJUnit(
            reports.map((path) => {
              const data = contents.get(path);
              if (!data) throw new Error('Missing saved report');
              return parseJUnit(data.toString('utf8'));
            }),
          );
          const assessment = assessTests(definition, summary);
          observed = assessment.observation;
          reason = assessment.reason;
        } catch (error) {
          reason = `Cannot interpret saved test evidence: ${String(error)}`;
        }
      } else {
        reason = 'Output truncated; cannot establish complete JUnit results';
      }
    }
    // Freshness of file reports was observed only by the runner. Re-parsing an old
    // copied report cannot override a failed/inconclusive observation from that run.
    if (check.observation !== 'pass' && observed === 'pass') {
      observed = check.observation;
      reason = `Original run was ${check.observation}: ${check.reason}`;
    }
    let candidateTarget: Verdict['checks'][number]['candidateTarget'];
    if (receipt.candidate && definition?.reuse === 'run-only') {
      const captureName = `${check.id}.candidate-http.json`;
      const bytes = contents.get(captureName);
      const digest = check.artifacts.find((artifact) => artifact.path === captureName)?.sha256;
      const window = check.candidateCaptureWindow;
      candidateTarget =
        target?.observation &&
        bytes &&
        sha256(bytes) === digest &&
        window &&
        Date.parse(window.startedAt) >= Date.parse(receipt.startedAt) &&
        Date.parse(window.finishedAt) <= Date.parse(receipt.finishedAt)
          ? assessCandidateCheckCapture(
              target.observation.manifest,
              target.manifest,
              target.observation.capture,
              bytes,
              window.startedAt,
              window.finishedAt,
            )
          : {
              relation: 'unknown',
              reason:
                'No intact fresh capture for the selected runtime observation; the command result is not a candidate-specific assertion.',
            };
    }
    // A command can succeed (or fail) against another running version. Retain
    // that execution fact, but do not attribute the result to this candidate.
    observations.set(
      check.id,
      candidateTarget && candidateTarget.relation !== 'recorded-match' ? 'inconclusive' : observed,
    );
    details.set(check.id, {
      id: check.id,
      execution: check.execution,
      observation: observed,
      reason,
      ...(candidateTarget ? { candidateTarget } : {}),
      artifacts: check.artifacts.map((a) => join(dirname(receiptPath), a.path)),
    });
  }
  const sourceApplicability = unknown ? 'unknown' : reasons.length ? 'stale' : 'current';
  const runOnly = checks.filter((check) => check.reuse === 'run-only').map((check) => check.id);
  const fresh = freshlyRecorded !== undefined && canonical(freshlyRecorded) === canonical(receipt);
  const historical = new Set(fresh ? [] : runOnly);
  if (historical.size)
    reasons.push(
      'Run-only checks have historical observations, not reusable current runtime evidence: ' +
        [...historical].join(', ') +
        '. Re-execute explicitly against the intended environment.',
    );
  const applicability =
    sourceApplicability === 'current' && historical.size ? 'unknown' : sourceApplicability;
  const assess = (historical: Set<string>): Verdict['obligations'] =>
    obligations.map((o) => {
      if ('external' in o) return { id: o.id, disposition: 'unresolved', reason: o.external };
      if (sourceApplicability !== 'current')
        return {
          id: o.id,
          disposition: 'unresolved',
          reason: 'Evidence no longer applies; inspect changes and re-run relevant checks',
        };
      const checks = o.checks.map((id) => receipt.checks.find((c) => c.id === id));
      if (checks.some((c) => c && !historical.has(c.id) && observations.get(c.id) === 'fail'))
        return { id: o.id, disposition: 'unsatisfied', reason: 'A required check failed' };
      if (
        o.checks.some((id) => {
          const target = details.get(id)?.candidateTarget;
          return target && target.relation !== 'recorded-match';
        })
      )
        return {
          id: o.id,
          disposition: 'unresolved',
          reason:
            'The check did not establish the selected candidate and runtime observation; inspect the original execution and target evidence.',
        };
      if (o.checks.some((id) => historical.has(id)))
        return {
          id: o.id,
          disposition: 'unresolved',
          reason: 'A run-only check requires a new observation of the intended runtime',
        };
      if (checks.some((c) => !c || observations.get(c.id) !== 'pass'))
        return {
          id: o.id,
          disposition: 'unresolved',
          reason: 'A required check is missing or inconclusive',
        };
      return {
        id: o.id,
        disposition: 'satisfied',
        reason:
          'Declared checks support this obligation; the semantic mapping still requires review',
      };
    });
  const decision = (items: Verdict['obligations']): Verdict['decision'] =>
    items.some((o) => o.disposition === 'unsatisfied')
      ? 'failed'
      : items.every((o) => o.disposition === 'satisfied')
        ? 'supported'
        : 'unresolved';
  const assessed = assess(historical);
  return {
    claim,
    applicability,
    reasons,
    ...(runOnly.length
      ? {
          runtimeEvidence: {
            state: fresh ? 'observed-this-run' : 'historical',
            checks: runOnly,
            inputApplicability: sourceApplicability,
            observedDecision: decision(historical.size ? assess(new Set<string>()) : assessed),
          },
        }
      : {}),
    checks: [...new Set(obligations.flatMap((o) => ('checks' in o ? o.checks : [])))].map(
      (id) =>
        details.get(id) ?? {
          id,
          execution: 'not-recorded',
          observation: 'inconclusive',
          reason: 'Required check has no execution record in this receipt',
          artifacts: [],
        },
    ),
    obligations: assessed,
    decision: decision(assessed),
  };
}
