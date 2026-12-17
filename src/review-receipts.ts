import { compareCompilerDiagnostics, parseTypeScriptDiagnostics } from './compiler-diagnostics.js';
import { junitDiagnostics, parseJUnit } from './junit.js';
import { opendir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { digestDefinition, openWorkspace } from './workspace.js';
import { readTaskDefinition, taskBinding } from './task.js';
import {
  receiptSchema,
  reviewExecutionRequestSchema,
  junitDiagnosticsSchema,
  type ReceiptIndex,
  type ReceiptArtifacts,
  testComparisonSelectionSchema,
  type TestComparison,
  type TestTransition,
  type DiagnosticComparison,
  type Receipt,
  type CheckReceipt,
} from './schema.js';

async function comparisonFile(root: string, id: string, input: unknown) {
  const selected = testComparisonSelectionSchema.parse(input);
  const before = await artifactReceipt(root, id, selected.receipt, selected.operation);
  if (digestDefinition(before.receipt.definition) !== before.receipt.definitionDigest)
    throw new Error('Receipt definition digest mismatch');
  const check = before.receipt.checks[selected.check];
  const artifact = check?.artifacts[selected.artifact];
  if (
    !check ||
    !artifact ||
    check.execution !== 'completed' ||
    (check.outputTruncated && /\.(stdout|stderr)$/.test(artifact.path))
  )
    throw new Error('Select a complete report from a completed execution');
  if (!before.receipt.definition.checks.some((definition) => definition.id === check.id))
    throw new Error('Check is not present in the recorded definition');
  if (
    before.digest !== selected.digest ||
    before.basis?.operationDigest !== selected.operationDigest
  )
    throw new Error('Selected receipt or operation changed; inspect it again');
  const file = await receiptArtifact(
    root,
    id,
    selected.receipt,
    selected.check,
    selected.artifact,
    selected.digest,
    false,
    selected.operation,
    selected.operationDigest,
  );
  return {
    selected,
    receipt: before.receipt,
    check,
    file,
    facts: {
      runId: before.receipt.runId,
      reportDigest: sha256(file.bytes),
      receiptDigest: before.digest,
      taskDigest: before.receipt.taskDigest,
      definitionDigest: before.receipt.definitionDigest,
      exitCode: check.exitCode,
    },
  };
}

type ComparisonSide = Awaited<ReturnType<typeof comparisonFile>>;
async function recheckComparison(
  root: string,
  id: string,
  sides: Pick<ComparisonSide, 'selected' | 'facts'>[],
) {
  // Recheck the first selection after reading the second; neither side may silently change.
  for (const side of sides) {
    const now = await artifactReceipt(root, id, side.selected.receipt, side.selected.operation);
    if (
      now.digest !== side.facts.receiptDigest ||
      now.basis?.operationDigest !== side.selected.operationDigest
    )
      throw new Error('Receipt or operation changed during comparison');
  }
}
function comparisonDifferences(
  left: { receipt: Receipt; check: CheckReceipt },
  right: { receipt: Receipt; check: CheckReceipt },
): TestComparison['differences'] {
  const sourceState = (receipt: Receipt) =>
    [...receipt.sources].sort((a, b) => a.id.localeCompare(b.id));
  return {
    task: left.receipt.taskDigest !== right.receipt.taskDigest,
    definition: left.receipt.definitionDigest !== right.receipt.definitionDigest,
    check:
      canonical(left.receipt.definition.checks.find((c) => c.id === left.check.id)) !==
      canonical(right.receipt.definition.checks.find((c) => c.id === right.check.id)),
    sources: canonical(sourceState(left.receipt)) !== canonical(sourceState(right.receipt)),
    unstableSources: [
      ...new Set(
        [...left.receipt.sources, ...right.receipt.sources]
          .filter((s) => s.before !== s.after)
          .map((s) => s.id),
      ),
    ],
  };
}

export async function compareReceiptDiagnostics(
  root: string,
  id: string,
  leftInput: unknown,
  rightInput: unknown,
): Promise<DiagnosticComparison> {
  const left = await comparisonFile(root, id, leftInput),
    right = await comparisonFile(root, id, rightInput);
  if (left.check.id !== right.check.id) throw new Error('Select the same check ID on both sides');
  const parsed = [left, right].map((side) => {
    const diagnostics = parseTypeScriptDiagnostics(
      new TextDecoder('utf-8', { fatal: true }).decode(side.file.bytes),
    );
    if (!diagnostics.length && side.check.exitCode !== 0)
      throw new Error(
        'Empty compiler output from a nonzero or unknown exit cannot establish absence',
      );
    return diagnostics;
  });
  if (!parsed[0]!.length && !parsed[1]!.length)
    throw new Error('At least one selected file must contain a supported compiler diagnostic');
  await recheckComparison(root, id, [left, right]);
  return {
    parser: 'typescript-text-v1',
    checkId: left.check.id,
    left: { ...left.facts, total: parsed[0]!.length, observation: left.check.observation },
    right: { ...right.facts, total: parsed[1]!.length, observation: right.check.observation },
    ...compareCompilerDiagnostics(parsed[0]!, parsed[1]!),
    differences: comparisonDifferences(left, right),
    applicability: 'not-checked',
  };
}

// Compare complete archived reports, never the bounded diagnostic list. All
// judgments here describe recorded statuses; they do not establish causality.
export async function compareReceiptTests(
  root: string,
  id: string,
  leftInput: unknown,
  rightInput: unknown,
): Promise<TestComparison> {
  async function read(input: unknown) {
    const { selected, receipt, check, file, facts } = await comparisonFile(root, id, input);
    const tests = parseJUnit(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes));
    if (!tests.total) throw new Error('Zero-test reports cannot be compared');
    if (tests.tests.some((test) => test.fileLevel))
      throw new Error('File-level wrapper tests cannot establish case identity');
    const { tests: _tests, ...summary } = tests;
    return {
      selected,
      receipt,
      check,
      tests: tests.tests,
      facts: { ...facts, summary },
    };
  }
  const left = await read(leftInput),
    right = await read(rightInput);
  if (left.check.id !== right.check.id) throw new Error('Select the same check ID on both sides');
  await recheckComparison(root, id, [left, right]);
  const l = new Map(left.tests.map((test) => [test.id, test.status])),
    r = new Map(right.tests.map((test) => [test.id, test.status]));
  const order: TestTransition[] = [
    'regressed',
    'improved',
    'skipped',
    'resumed',
    'added',
    'removed',
    'unchanged',
  ];
  const counts: TestComparison['counts'] = {
    regressed: 0,
    improved: 0,
    skipped: 0,
    resumed: 0,
    added: 0,
    removed: 0,
    unchanged: 0,
  };
  const rows = [...new Set([...l.keys(), ...r.keys()])].map((id) => {
    const before = l.get(id) ?? null,
      after = r.get(id) ?? null;
    const transition: TestTransition =
      before === null
        ? 'added'
        : after === null
          ? 'removed'
          : before === after
            ? 'unchanged'
            : after === 'skip'
              ? 'skipped'
              : before === 'skip'
                ? 'resumed'
                : after === 'fail'
                  ? 'regressed'
                  : 'improved';
    counts[transition]++;
    return { id, before, after, transition };
  });
  rows.sort(
    (a, b) =>
      order.indexOf(a.transition) - order.indexOf(b.transition) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return {
    left: left.facts,
    right: right.facts,
    checkId: left.check.id,
    counts,
    cases: rows.slice(0, 200).map((row) => ({
      ...row,
      id: row.id.slice(0, 1024),
      identityDigest: sha256(row.id),
      shortened: row.id.length > 1024,
    })),
    omitted: Math.max(0, rows.length - 200),
    differences: comparisonDifferences(left, right),
    applicability: 'not-checked',
  };
}

async function artifactReceipt(root: string, id: string, path: string, operation?: string) {
  const match = /^\.clinx\/runs\/([a-f0-9-]{36})\/receipt\.json$/.exec(path);
  if (!match) throw new Error('Select a receipt in .clinx/runs/UUID/receipt.json');
  receiptSchema.shape.runId.parse(match[1]);
  const workspace = await openWorkspace(root);
  const task = await readTaskDefinition(workspace, id);
  const bytes = await readBounded(await boundedPath(workspace.root, path), 256 * 1024);
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('Invalid receipt JSON; inspect the saved record locally');
  }
  const receipt = receiptSchema.parse(value);
  if (receipt.runId !== match[1]) throw new Error('Receipt run identity mismatch');
  let taskDigest: string;
  let basis: ReceiptArtifacts['basis'];
  if (operation !== undefined) {
    reviewExecutionRequestSchema.shape.input.shape.id.parse(operation);
    const requestBytes = await readBounded(
      await boundedPath(workspace.root, `.clinx/review-operations/${id}/${operation}/request.json`),
      256 * 1024,
    );
    let raw: unknown;
    try {
      raw = JSON.parse(requestBytes.toString('utf8'));
    } catch {
      throw new Error('Invalid operation JSON; inspect the local record');
    }
    const request = reviewExecutionRequestSchema.parse(raw);
    if (
      request.taskId !== id ||
      request.input.id !== operation ||
      request.input.scenario !== request.scenario?.id ||
      request.runId !== receipt.runId ||
      request.input.claim !== receipt.claim ||
      request.taskDigest !== receipt.taskDigest ||
      canonical(request.input.candidate ?? null) !==
        canonical(receipt.candidate?.selection ?? null) ||
      canonical(request.definition) !== canonical(receipt.definition) ||
      digestDefinition(receipt.definition) !== receipt.definitionDigest ||
      receipt.checks.some((c) => !request.definition.checks.some((check) => check.id === c.id))
    )
      throw new Error('Operation does not bind this task, receipt and check definition');
    taskDigest = request.taskDigest;
    let currentTask: NonNullable<ReceiptArtifacts['basis']>['currentTask'] = 'unavailable';
    try {
      currentTask = (await taskBinding(workspace, task)) === taskDigest ? 'matches' : 'changed';
    } catch {
      /* Historical ownership is established by the saved request, not current references. */
    }
    basis = { operation, operationDigest: sha256(requestBytes), currentTask };
  } else {
    taskDigest = await taskBinding(workspace, task);
    if (receipt.taskDigest !== taskDigest)
      throw new Error(
        'Receipt does not match this task agreement and context; inspect its historical task locally',
      );
    if (!task.claims?.includes(receipt.claim))
      throw new Error('Receipt claim is not declared by this task');
  }
  if (new Set(receipt.checks.map((c) => c.id)).size !== receipt.checks.length)
    throw new Error('Duplicate receipt check IDs');
  const paths = receipt.checks.flatMap((c) => c.artifacts.map((a) => a.path));
  if (new Set(paths).size !== paths.length) throw new Error('Duplicate receipt artifact paths');
  return {
    receipt,
    taskDigest,
    basis,
    digest: sha256(bytes),
    directory: await boundedPath(workspace.root, dirname(path)),
  };
}

// Navigation only: saved outcomes are not recomputed here. Reconciliation remains
// the sole source of current applicability and verdicts.
export async function inspectReceiptArtifacts(
  root: string,
  id: string,
  path: string,
  operation?: string,
): Promise<ReceiptArtifacts> {
  const { receipt, digest, taskDigest, basis } = await artifactReceipt(root, id, path, operation);
  return {
    path,
    runId: receipt.runId,
    claim: receipt.claim,
    receiptDigest: digest,
    taskDigest,
    ...(receipt.candidate ? { candidate: receipt.candidate } : {}),
    ...(basis ? { basis } : {}),
    integrity: 'not-checked',
    applicability: 'not-checked',
    checks: receipt.checks.map(
      ({
        id,
        execution,
        observation,
        reason,
        exitCode,
        signal,
        outputTruncated,
        artifacts,
        summary,
      }) => {
        const definitions = receipt.definition.checks.filter((check) => check.id === id);
        const result = definitions.length === 1 ? definitions[0]!.result : undefined;
        // Match the runner's exact archive name only when the saved definition declares
        // one complete report. A suffix alone must never pick a log as a report.
        const reportPath =
          result?.format === 'junit'
            ? result.from === 'stdout'
              ? !outputTruncated
                ? `${id}.stdout`
                : undefined
              : result.paths.length === 1
                ? `${id}.0.xml`
                : undefined
            : undefined;
        const matches = artifacts.flatMap((artifact, index) =>
          artifact.path === reportPath ? [index] : [],
        );
        const junitReportArtifact =
          execution === 'completed' &&
          summary &&
          summary.total > 0 &&
          digestDefinition(receipt.definition) === receipt.definitionDigest &&
          matches.length === 1
            ? matches[0]
            : undefined;
        return {
          id,
          execution,
          observation,
          reason,
          exitCode,
          signal,
          outputTruncated,
          artifacts,
          ...(junitReportArtifact === undefined ? {} : { junitReportArtifact }),
        };
      },
    ),
  };
}

export async function receiptArtifact(
  root: string,
  id: string,
  path: string,
  check: number,
  artifact: number,
  expectedDigest: string,
  preview = false,
  operation?: string,
  expectedOperationDigest?: string,
  diagnostics = false,
) {
  if (!Number.isSafeInteger(check) || check < 0 || !Number.isSafeInteger(artifact) || artifact < 0)
    throw new Error('Invalid receipt artifact index');
  if (!/^[a-f0-9]{64}$/.test(expectedDigest))
    throw new Error('Inspect the receipt before reading its artifacts');
  if (
    operation === undefined
      ? expectedOperationDigest !== undefined
      : !/^[a-f0-9]{64}$/.test(expectedOperationDigest ?? '')
  )
    throw new Error('Inspect the operation binding before reading its artifacts');
  const before = await artifactReceipt(root, id, path, operation);
  if (before.basis?.operationDigest !== expectedOperationDigest)
    throw new Error('Operation changed since inspection; inspect it again');
  if (before.digest !== expectedDigest)
    throw new Error('Receipt changed since inspection; inspect it again');
  const checked = before.receipt.checks[check];
  const selected = checked?.artifacts[artifact];
  if (!selected) throw new Error('Artifact is not declared in this receipt');
  const bytes = await readBounded(
    await boundedPath(before.directory, selected.path),
    8 * 1024 * 1024,
  );
  if (sha256(bytes) !== selected.sha256)
    throw new Error('Artifact integrity mismatch; read refused');
  const after = await artifactReceipt(root, id, path, operation);
  if (after.digest !== expectedDigest || after.basis?.operationDigest !== expectedOperationDigest)
    throw new Error('Receipt or operation changed while reading; inspect it again');
  let junit;
  if (diagnostics) {
    if (preview) throw new Error('JUnit diagnostics require the complete archived file');
    if (
      checked!.execution !== 'completed' ||
      (checked!.outputTruncated && /\.(stdout|stderr)$/.test(selected.path))
    )
      throw new Error('Execution did not retain complete output; inspect raw bytes instead');
    try {
      junit = junitDiagnosticsSchema.parse(
        junitDiagnostics(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      );
    } catch {
      throw new Error(
        'No complete supported JUnit report: invalid UTF-8, malformed XML, ambiguous IDs or inconsistent counts. Inspect raw bytes.',
      );
    }
  }
  // Verify the entire retained file before exposing even a prefix. A valid head
  // must not conceal tampering later in the archive.
  return {
    bytes: preview ? bytes.subarray(0, 64 * 1024) : bytes,
    ...(junit ? { junit } : {}),
    totalBytes: bytes.length,
    previewTruncated: preview && bytes.length > 64 * 1024,
    filename: `${before.receipt.runId}-${check}-${artifact}.bin`,
  };
}

// Discovery reports saved metadata, never reconciles or picks a passing run.
// Receipt v2 has no task ID; require the full current task/context digest instead.
export async function receiptIndex(root: string, id: string): Promise<ReceiptIndex> {
  const workspace = await openWorkspace(root);
  const task = await readTaskDefinition(workspace, id);
  const digest = await taskBinding(workspace, task);
  const index: ReceiptIndex = {
    records: [],
    issues: [],
    truncated: false,
    inspected: 0,
    taskDigest: digest,
    applicability: 'not-checked',
  };
  let remaining = 4 * 1024 * 1024;
  try {
    const directory = await opendir(await boundedPath(workspace.root, '.clinx/runs'));
    for await (const entry of directory) {
      if (index.inspected === 64 || remaining < 256 * 1024) {
        index.truncated = true;
        break;
      }
      index.inspected++;
      const path = `.clinx/runs/${entry.name}/receipt.json`;
      try {
        receiptSchema.shape.runId.parse(entry.name);
        const bytes = await readBounded(
          await boundedPath(workspace.root, path),
          Math.min(256 * 1024, remaining),
        );
        remaining -= bytes.length;
        let value: unknown;
        try {
          value = JSON.parse(bytes.toString('utf8'));
        } catch {
          throw new Error('Invalid receipt JSON; inspect the saved record locally');
        }
        const receipt = receiptSchema.parse(value);
        if (receipt.runId !== entry.name) throw new Error('Receipt run identity mismatch');
        if (receipt.taskDigest !== digest) continue;
        index.records.push({
          path,
          runId: receipt.runId,
          claim: receipt.claim,
          startedAt: receipt.startedAt,
          finishedAt: receipt.finishedAt,
          checks: receipt.checks.length,
          ...(receipt.candidate
            ? { candidate: receipt.candidate, receiptDigest: sha256(bytes) }
            : {}),
        });
      } catch (error) {
        index.issues.push({ path, error: String(error).slice(0, 2048) });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      index.issues.push({ path: '.clinx/runs', error: String(error).slice(0, 2048) });
  }
  index.records.sort((a, b) =>
    a.finishedAt > b.finishedAt ? -1 : a.finishedAt < b.finishedAt ? 1 : a.path < b.path ? -1 : 1,
  );
  return index;
}
