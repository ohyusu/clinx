import { readContextInput } from '../workspace.js';
import { pin, verifyFacts } from './oracle.js';
import { baseline, gradeSample } from './baseline.js';
import { evaluate, type EvaluationContext } from './service.js';

export const evaluationHelp = [
  'clinx evaluate baseline | grade SAMPLE.json',
  'clinx evaluate grade --pin KEY.json | grade FACTS.json --oracle KEY.json --expect SHA256',
  'clinx evaluate freeze STUDY.json | record OBSERVATION.json',
  'clinx evaluate registration STUDY | report STUDY | samples STUDY',
  'clinx evaluate prepare FILE | suggest "Goal"',
  'clinx evaluate propose FILE | review FILE | posttest FILE | withdraw FILE',
  'clinx evaluate improvement ID | recommend ID SCOPE REVISION_SHA256',
  'Add --project ID for project operations. The public baseline is a self-test, never a field trial.',
].join('\n');
export async function evaluationCommand(
  args: string[],
  context?: EvaluationContext | ((action: string, input: unknown) => Promise<unknown>),
): Promise<unknown> {
  const [action, id, scope, revision] = args;
  if (!action || action === '--help' || action === 'help') return evaluationHelp;
  if (action === 'baseline' && args.length === 1) return baseline();
  const load = async (path: string) => {
    const json = await readContextInput(path, 2 * 1024 * 1024);
    try {
      return JSON.parse(json) as unknown;
    } catch {
      throw new Error('Invalid evaluation JSON');
    }
  };
  if (action === 'grade' && id === '--pin' && args.length === 3 && scope)
    return pin(await load(scope));
  if (
    action === 'grade' &&
    args.length === 6 &&
    id &&
    scope === '--oracle' &&
    revision &&
    args[4] === '--expect' &&
    args[5]
  )
    return verifyFacts(await load(id), await load(revision), args[5]);
  if ((args.length !== 2 && action !== 'recommend') || !id) throw new Error(evaluationHelp);
  const file = () => load(id);
  if (action === 'grade') return gradeSample(await file());
  if (!context) throw new Error('Select an authorized project to use the evaluation journal');
  const run =
    typeof context === 'function'
      ? context
      : (kind: string, value: unknown) => evaluate(context, kind, value);
  if (action === 'suggest') return run('suggest', id);
  if (action === 'prepare') return run('prepare', await file());
  if (action === 'recommend' && args.length === 4) return run(action, { id, scope, revision });
  if (['registration', 'samples', 'report', 'improvement'].includes(action)) return run(action, id);
  if (['freeze', 'record', 'propose', 'review', 'posttest', 'withdraw'].includes(action))
    return run(action, await file());
  throw new Error(evaluationHelp);
}
