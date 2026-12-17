import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { canonical, inside, writeNew } from './files.js';
import { context } from './task.js';
import { openWorkspace } from './workspace.js';
import { reconcile } from './verify.js';
import type { DeliverySnapshot } from './schema.js';
import { renderDeliveryHtml } from './delivery-view.js';
import { CliError, errorResult } from './output.js';

export async function delivery(
  root: string,
  id: string,
  options: { receipt?: string; claim?: string; to?: string; locale?: 'en' | 'zh-CN' } = {},
): Promise<{ delivery: DeliverySnapshot; exported: string | null }> {
  const workspace = await openWorkspace(root);
  const saved = await context(workspace, id);
  const task = saved.task;
  const claim = options.claim ?? task.defaultClaim ?? null;
  if (claim !== null && !task.claims?.includes(claim))
    throw new CliError('USAGE', `Unknown claim: ${claim}`, 'Select a claim declared by this task.');
  if (options.receipt && claim === null)
    throw new CliError(
      'USAGE',
      'This task has no verification plan',
      'Review claims and obligations before selecting a receipt.',
    );
  const receipt: DeliverySnapshot['receipt'] = {
    path: null,
    state: 'not-selected',
    verdict: null,
    issue: null,
  };
  if (options.receipt) {
    // Normalize the explicitly selected workspace alias exactly as reconcile does.
    const selected =
      isAbsolute(options.receipt) && inside(resolve(root), resolve(options.receipt))
        ? relative(resolve(root), resolve(options.receipt))
        : options.receipt;
    receipt.path = selected;
    try {
      receipt.verdict = await reconcile(workspace, id, selected, claim!);
      // Do not attach a verdict for a concurrently revised agreement to older text.
      const after = await context(workspace, id);
      if (canonical(after.task) !== canonical(task) || after.taskDigest !== saved.taskDigest)
        throw new Error('Task or referenced context changed while reading; generate a new view');
      receipt.state = 'evaluated';
    } catch (error) {
      receipt.state = 'unreadable';
      receipt.verdict = null;
      receipt.issue = errorResult(error, 'delivery').error;
    }
  }
  const obligations: DeliverySnapshot['obligations'] = (task.obligations ?? [])
    .filter((obligation) => claim !== null && obligation.claims.includes(claim))
    .map((obligation) => {
      const assessed = receipt.verdict?.obligations.find((item) => item.id === obligation.id);
      return {
        id: obligation.id,
        description: obligation.description,
        kind: 'checks' in obligation ? 'checks' : 'external',
        checks: 'checks' in obligation ? obligation.checks : [],
        external: 'external' in obligation ? obligation.external : null,
        disposition: assessed?.disposition ?? 'not-assessed',
        reason: assessed?.reason ?? 'No usable selected receipt; this obligation was not assessed.',
      };
    });
  const next: DeliverySnapshot['next'] = [];
  if (saved.changes.length)
    next.push({
      kind: 'continuity',
      description: 'Inspect the listed input and handoff changes before continuing saved work.',
    });
  if (receipt.issue)
    next.push({
      kind: 'verification',
      description: `Inspect the selected receipt: ${receipt.issue}`,
    });
  else if (claim && !receipt.verdict)
    next.push({
      kind: 'verification',
      description:
        'Select a saved receipt, or preview and run the reviewed checks within existing authority.',
    });
  for (const obligation of obligations.filter((item) => item.disposition !== 'satisfied'))
    next.push({
      kind: obligation.kind === 'external' ? 'external' : 'verification',
      description:
        obligation.kind === 'external'
          ? `${obligation.id}: obtain the required independent observation or decision: ${obligation.external}`
          : `${obligation.id}: inspect ${obligation.checks.join(', ')} and its evidence before deciding what to rerun.`,
    });
  if (saved.evidence.records.length || saved.evidence.issues.length || saved.evidence.truncated)
    next.push({
      kind: 'observation',
      description:
        'Review saved observer assertions with evidence list. Their integrity, current binding and remote state have not been checked here.',
    });
  if (saved.checkpoint) next.push({ kind: 'handoff', description: saved.checkpoint.note.next });
  else
    next.push({
      kind: 'handoff',
      description:
        'Read the requirement and current sources; save a concrete next action when handing off.',
    });
  if (saved.feedback.records.length || saved.feedback.issues.length || saved.feedback.truncated)
    next.unshift({
      kind: 'feedback',
      description:
        'Inspect feedback list for this task, including recorded resolutions, history issues and changed inputs. No check automatically closes a consumer report.',
    });
  const snapshot: DeliverySnapshot = {
    version: 1,
    generatedAt: new Date().toISOString(),
    task,
    taskDigest: saved.taskDigest,
    claim,
    otherClaims: (task.claims ?? []).filter((item) => item !== claim),
    continuity: saved.continuity,
    changes: saved.changes,
    checkpoint: saved.checkpoint,
    receipt,
    obligations,
    evidence: saved.evidence,
    feedback: saved.feedback,
    next,
    limits: [
      'Local snapshot at generation time; later source, artifact or remote changes are not tracked by this exported view.',
      'Only the explicitly selected receipt and claim are assessed. No receipts are merged; other claims remain unassessed.',
      'Checks, attachments, saved handoff notes and authority are distinct. A supported claim is not complete delivery or release approval.',
      'Observer outcomes are unverified assertions here. Artifacts and remote state are not inspected by this view.',
      'Declared inputs bound the assessment. Omitted dependencies and concurrent filesystem edits are not ruled out.',
    ],
  };
  let exported: string | null = null;
  if (options.to !== undefined) {
    if (!options.to.trim() || !options.to.toLowerCase().endsWith('.html'))
      throw new CliError(
        'USAGE',
        '--to must name a new .html file',
        'Use an absent file in an existing directory.',
      );
    const lexical = resolve(options.to);
    const parent = await realpath(dirname(lexical));
    const target = join(parent, basename(lexical));
    // Exclusive publication rejects existing files and symlinks, preserving user bytes.
    await writeNew(target, renderDeliveryHtml(snapshot, options.locale ?? 'en'));
    exported = target;
  }
  return { delivery: snapshot, exported };
}
