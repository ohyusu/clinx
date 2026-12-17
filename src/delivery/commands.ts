import { recoveryView } from './recovery.js';
import { setupProfile } from './setup.js';
import { parseArgs } from 'node:util';
import { readJson } from '../evidence.js';
import { ensure } from '../identity.js';
import type { Workspace } from '../task.js';
import { deliveryStatus, Journal } from './journal.js';
import { previewDelivery } from './plan.js';
import { runDelivery } from './run.js';

export const deliveryHelp = `clinx deliver web-profile --root DIR --page FILE [--path /] [--asset FILE ...]
  --write FILE [--write FILE ...] --config FILE [--recipe FILE] --base http://127.0.0.1:PORT
  --host codex|claude|command --executable PATH [--editor FILE] --browser PATH
  --selector CSS --expect TEXT [--task-label PLACE] --protect CSS --keep TEXT [--save NEW_FILE]
clinx deliver profile --file PLAN.json [--save NEW_FILE]
  Both profile commands support --title NAME and --ttl SECONDS. They start no program.
  Two-project browser checks can replay reviewed requests (visit) and open one local result (outcome). See docs/probes.md.
  Enable a reviewed profile with clinx serve --root DIR --delivery-profile FILE. Repeat --root for every linked project. In a plan, links contain id and root. Use @id/file for linked sources and outputs.
clinx deliver preview --file PLAN.json
clinx deliver run --file PLAN.json --approve DIGEST --request ID
clinx deliver recovery WORK [--project ID] [--request ID] [--root DIR ...]
  Read a personal summary without a profile. No host is started. Omit --request for the active or most recent delivery.
clinx deliver status ID
clinx deliver release ID --approve DIGEST --review REASON
Personal, local projects only. Preview starts no program. With open feedback, add followUp entries with issueId, before, steps and after for the reports to address. Review this text for sharing with the host. This never closes feedback. See docs/delivery.md. Run authorizes one reviewed plan with 0–2 repairs. Inspect the original request after interruption. Release only clears an unresolved delivery lock after manual reconciliation. No rollback, acceptance or deployment.`;

export async function deliveryCommand(
  args: string[],
  api: Workspace,
  scope: string,
): Promise<unknown> {
  const [verb, ...rest] = args;
  if (!verb || verb === 'help' || verb === '--help') return deliveryHelp;
  if (verb === 'web-profile' || verb === 'profile') return setupProfile(args, api, scope);
  const { positionals, values, tokens } = parseArgs({
    tokens: true,
    args: rest,
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      approve: { type: 'string' },
      request: { type: 'string' },
      review: { type: 'string' },
      root: { type: 'string', multiple: true },
    },
  });
  ensure(
    tokens.filter((t) => t.kind === 'option' && t.name !== 'root').length ===
      Object.keys(values).filter((k) => k !== 'root').length,
    'INPUT',
    'Specify each delivery option once',
  );
  const { file, approve, request, review } = values;
  const id = positionals.length === 1 ? positionals[0] : null;
  const n = Object.keys(values).filter((k) => k !== 'root').length;
  ensure(
    !values.root || (verb === 'recovery' && values.root.length <= 12),
    'INPUT',
    'Only recovery accepts --root, up to 12 directories',
  );
  if (verb === 'recovery' && id && n === (request ? 1 : 0))
    return recoveryView(api, scope, values.root ?? [], id, request);
  if (verb === 'status' && id && n === 0) return deliveryStatus(api, scope, id);
  if (verb === 'release' && id && approve && review && n === 2) {
    const actor = await api.me();
    ensure(api.personal && actor.actor === 'self', 'ROLE', 'Personal delivery only');
    const journal = new Journal(scope, api.project, actor.actor);
    try {
      const record = journal.get(id);
      ensure(
        record && !(await api.result(record.work)).work.pending,
        'PENDING',
        'Check the original request and resolve pending verification first',
      );
      return journal.release(id, approve, review);
    } finally {
      journal.close();
    }
  }
  if (verb === 'preview' && file && !positionals.length && n === 1)
    return previewDelivery(api, scope, await readJson(file));
  if (verb === 'run' && file && approve && request && n === 3 && !positionals.length) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    try {
      return await runDelivery(
        api,
        scope,
        await readJson(file),
        request,
        approve,
        controller.signal,
      );
    } finally {
      process.removeListener('SIGTERM', stop);
      process.removeListener('SIGINT', stop);
    }
  }
  throw Error(deliveryHelp);
}
