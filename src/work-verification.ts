import { canonical, sha256 } from './files.js';
import { readHostTurn } from './host-turn-records.js';
import { hostDirectory } from './host-sessions.js';
import { inspectHostCheckout } from './host-checkout.js';
import { CliError } from './output.js';
import { workVerificationSelectionSchema } from './schema.js';
import { selectedWorkItemContext } from './work-items.js';

/** Explicit local linkage, not proof that an AI authored or executed a check.
 * No native connection is opened and no project check is launched by this read. */
export async function verificationWork(
  root: string,
  task: string,
  value: unknown,
  taskDigest?: string,
) {
  const selection = workVerificationSelectionSchema.parse(value);
  const record = await readHostTurn(root, task, selection.id);
  if (record.continuationIssue || sha256(canonical(record.request)) !== selection.digest)
    throw new Error('Selected AI work changed or its original context cannot be verified');
  if (!record.request.taskDigest)
    throw new Error('This older AI work has no task binding for associated verification');
  if (!record.turn || record.state === 'not-started')
    throw new Error('Selected AI work has no confirmed native turn; checks were not started');
  if (taskDigest !== undefined) {
    if (record.request.taskDigest !== taskDigest)
      throw new Error(
        'The task agreement changed since this AI work; prepare work for the current task',
      );
    if (record.request.input.workItem) {
      const item = await selectedWorkItemContext(root, task, record.request.input.workItem);
      if (!record.request.input.source || !item.sourceIds.includes(record.request.input.source))
        throw new Error('Selected AI work is outside its work item source scope');
      if (
        record.request.input.scenario &&
        item.item.scenarios &&
        !item.item.scenarios.includes(record.request.input.scenario)
      )
        throw new Error('Selected AI work scenario is outside its work item');
    }
    const target = await hostDirectory(root, task, record.request.input.source);
    if (target.directory !== record.request.cwd)
      throw new Error('The selected AI project moved; prepare work in the intended project');
    const baseline = record.request.checkout;
    if (baseline?.state === 'observed') {
      const inspected = await inspectHostCheckout(target.directory),
        current = inspected.checkout;
      if (current.state !== 'observed') {
        const retry = ['timeout', 'metadata-changed'].includes(inspected.issue ?? '');
        const messages = {
          timeout: 'The current Git metadata read exceeded its time limit',
          'metadata-changed': 'Git metadata changed during this read',
          'output-limit': 'The current Git metadata exceeded its read limit',
          'process-unavailable': 'The Git metadata reader could not be started',
          'head-unavailable': 'The current HEAD could not be verified as a local commit',
          'repository-unreadable': 'The current repository metadata could not be read',
        };
        throw new CliError(
          retry ? 'WORK_VERIFICATION_RETRY_READ' : 'WORK_VERIFICATION_GIT_UNAVAILABLE',
          messages[inspected.issue ?? 'repository-unreadable'] + '; checks were not started',
          retry
            ? 'Retry this read before starting checks. The original work and branch baseline are retained; nothing will be replayed automatically.'
            : 'Inspect Git availability, project access and local HEAD, then retry this read before starting checks. The original work and branch baseline are retained.',
        );
      }
      if (
        current.root !== baseline.root ||
        current.gitDirectory !== baseline.gitDirectory ||
        current.branch !== baseline.branch
      )
        throw new Error(
          'The selected AI checkout changed; review the intended branch before checking',
        );
    }
  }
  return { selection, record, workItem: record.request.input.workItem ?? null };
}

export async function selectVerificationWork(root: string, task: string, id: string) {
  const record = await readHostTurn(root, task, id);
  return verificationWork(root, task, { id, digest: sha256(canonical(record.request)) });
}
