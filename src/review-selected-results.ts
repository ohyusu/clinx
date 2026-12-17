import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import {
  assertDeliveryProgressUnchanged,
  inspectDeliveryResults,
  parseDeliveryProgress,
  readDeliveryProgress,
} from './delivery-progress.js';
import { readDeliveryRounds } from './delivery-cycle.js';
import type { readHostTurn } from './host-turn-records.js';
import {
  deliveryStartRequestSchema,
  type DeliveryProgress,
  type DeliveryResultsView,
} from './schema.js';

/** Select only references from the reviewed, registered native delivery round.
 * This reads existing archives; it neither chooses newer evidence nor recovers output. */
export async function reviewSelectedResults(
  root: string,
  task: string,
  work: Pick<
    Awaited<ReturnType<typeof readHostTurn>>,
    'request' | 'requestDigest' | 'result' | 'output'
  >,
) {
  const finals = work.output?.messages.filter((message) => message.phase === 'final_answer');
  if (!finals || finals.length !== 1 || finals[0]!.truncated) return null;
  let declared: DeliveryProgress;
  try {
    declared = parseDeliveryProgress(finals[0]!.text);
  } catch {
    return null;
  }
  const operation = work.request.input.id;
  const view = {
    operation,
    delivery: declared.delivery,
    progressDigest: null as string | null,
    report: null as DeliveryProgress | null,
    results: null as DeliveryResultsView | null,
    issue: null as string | null,
  };
  try {
    const progress = await readDeliveryProgress(root, task, {
      operation,
      delivery: declared.delivery,
    });
    if (
      progress.origin.requestDigest !== work.requestDigest ||
      canonical(progress.result) !== canonical(work.result)
    )
      throw new Error('The selected delivery work changed during result review; refresh');
    const path = `.clinx/delivery-delegations/${task}/${declared.delivery}/request.json`;
    const readRequest = async () => readBounded(await boundedPath(root, path), 256 * 1024);
    const requestBytes = await readRequest();
    const request = deliveryStartRequestSchema.parse(JSON.parse(requestBytes.toString('utf8')));
    if (request.taskId !== task || request.input.id !== declared.delivery)
      throw new Error('The selected delivery root identity differs');
    const rounds = await readDeliveryRounds(root, request);
    const selected = rounds.find((round) => round.operation === operation);
    if (!selected) throw new Error('The selected work is not a registered round of this delivery');
    const results = await inspectDeliveryResults(root, task, progress);
    if (sha256(await readRequest()) !== sha256(requestBytes))
      throw new Error('The original delivery request changed during result review');
    const after = (await readDeliveryRounds(root, request)).find(
      (round) => round.operation === operation,
    );
    if (!after || canonical(after) !== canonical(selected))
      throw new Error('The selected delivery round changed during result review');
    await assertDeliveryProgressUnchanged(root, task, progress);
    view.progressDigest = progress.progressDigest;
    view.report = progress.report;
    view.results = results;
  } catch (error) {
    view.issue = String(error).slice(0, 2048);
  }
  return view;
}
