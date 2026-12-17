import { ScopeLimit, RequestedResult } from '../schema.js';
import { parseArgs } from 'node:util';
import { compareArtifacts } from './artifact-comparison.js';
import { ensure } from '../identity.js';
import { assess } from '../inspect.js';
import { reviewPullRequest, reviewSnapshot } from './review.js';
export const contextHelp = [
  'clinx context assess --goal TEXT --root DIRECTORY [--root DIRECTORY ...] [--result explanation|patch|both] [--limit read|tests|patch-text|patch]',
  'clinx context compare --root DIRECTORY --expected FILE --normal FILE --recovered FILE --format csv|tsv|ndjson --key FIELD',
  'Use three distinct relative paths under the root. Read-only comparison. Zero exit requires an exact match. Acceptance remains separate.',
  'clinx context pr --repo OWNER/REPO --number N [--head SHA] [--app APP_ID] [--require NAME ...] [--run ID --artifact NAME ...]',
  'clinx context review --repo OWNER/REPO --head SHA --file SNAPSHOT.json [--number N] [--require NAME ...]',
  'Assess is local and static. Only pr requests public GitHub metadata over HTTPS. Imported records are unverified.',
].join('\n');

export async function contextCommand(args: string[]): Promise<unknown> {
  const [kind, ...other] = args;
  if (!kind || kind === 'help' || kind === '--help') return contextHelp;
  const string = { type: 'string' } as const;
  const many = { ...string, multiple: true } as const;
  if (kind === 'compare') {
    const options = {
      root: string,
      expected: string,
      normal: string,
      recovered: string,
      format: string,
      key: string,
    };
    const { values, tokens } = parseArgs({ args: other, options, strict: true, tokens: true });
    const { root, expected, normal, recovered, format, key } = values;
    ensure(
      tokens.length === Object.keys(options).length &&
        root &&
        expected &&
        normal &&
        recovered &&
        key &&
        (format === 'csv' || format === 'tsv' || format === 'ndjson'),
      'INPUT',
      contextHelp,
    );
    return compareArtifacts({ root, expected, normal, recovered, format, key });
  }
  if (kind === 'assess') {
    const { values, tokens } = parseArgs({
      args: other,
      tokens: true,
      options: { goal: string, root: many, limit: string, result: string },
      strict: true,
    });
    if (!values.goal || !values.root?.length) throw new Error(contextHelp);
    for (const name of ['goal', 'limit', 'result'])
      ensure(
        tokens.filter((t) => t.kind === 'option' && t.name === name).length <= 1,
        'INPUT',
        'Choose one --' + name + ' value',
      );
    return assess({
      goal: values.goal,
      roots: values.root,
      limit: ScopeLimit.optional().parse(values.limit),
      result: RequestedResult.optional().parse(values.result),
    });
  }
  if (kind !== 'pr' && kind !== 'review') throw new Error(contextHelp);
  const { values } = parseArgs({
    args: other,
    options: {
      repo: string,
      number: string,
      head: string,
      file: string,
      app: string,
      require: many,
      run: string,
      artifact: many,
    },
    strict: true,
  });
  if (
    !values.repo ||
    (kind === 'pr' && values.file !== undefined) ||
    (kind === 'review' && !values.file)
  )
    throw new Error(contextHelp);
  const number = (n: string) => {
    if (!/^[1-9]\d{0,15}$/.test(n)) throw new Error('Expected a positive decimal number');
    return Number(n);
  };
  const query = {
    repo: values.repo,
    ...(values.number !== undefined ? { number: number(values.number) } : {}),
    ...(values.head !== undefined ? { head: values.head } : {}),
    ...(values.app !== undefined ? { app: number(values.app) } : {}),
    ...(values.run !== undefined ? { run: number(values.run) } : {}),
    require: values.require ?? [],
    artifact: values.artifact ?? [],
  };
  return kind === 'pr' ? reviewPullRequest(query) : reviewSnapshot(values.file!, query);
}
