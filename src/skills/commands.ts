import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { sourceKind } from '../resources.js';
import {
  applyInstallation,
  installationStatus,
  previewInstallation,
  recoverInstallation,
} from '../install.js';
import { SkillLibrary, observationSchema } from './service.js';

export const skillsHelp = `clinx skills COMMAND [--state DIRECTORY]
  list
  import SOURCE offline|project|team DIRECTORY [--digest SHA256]
  import SOURCE git LOCAL_REPOSITORY --commit FULL_COMMIT [--subdir PATH] [--digest SHA256]
  group NAME SOURCE/NAME@VERSION... [--required SOURCE/NAME@VERSION]...
  suggest QUERY [--project PROJECT] [--permit PERMISSION]...
  preview TASK REF... [--project PROJECT] [--query QUERY] [--permit PERMISSION]...
  lock TASK REF... --confirm PREVIEW_DIGEST [same options as preview]
  inspect TASK
  read TASK NAME [FILE]
  install TASK NAME HOST_DIRECTORY [--confirm PREVIEW_DIGEST]
  remove NAME HOST_DIRECTORY [--confirm PREVIEW_DIGEST]
  status NAME HOST_DIRECTORY
  recover|cancel NAME HOST_DIRECTORY OPERATION_ID
  observe TASK NAME DIGEST HOST KIND EVIDENCE_ID [--result better|worse|same|inconclusive] [--inspect]
  export-observations TASK
  stop-observing TASK
  forget-observations TASK ID...|all [--confirm PREVIEW_DIGEST]
  decline|allow SOURCE/NAME@VERSION
  withdraw SOURCE/NAME@VERSION REASON
REF may be a unique name, source/name, source/name@version or +group.
Install and remove only preview until you pass --confirm. No command runs a skill.
Observation kinds: visible, read, reported-used, reported-unused, action-aligned, comparison.
Use --inspect with observe to return the receipt and current inspection together.
CLI observations are reports. Host discovery, use and benefit require separate evidence.`;

export async function skillsCommand(args: string[]): Promise<unknown> {
  if (!args.length || args[0] === 'help' || args[0] === '--help') return skillsHelp;
  const { positionals, values, tokens } = parseArgs({
    tokens: true,
    args,
    allowPositionals: true,
    strict: true,
    options: {
      state: { type: 'string' },
      commit: { type: 'string' },
      subdir: { type: 'string' },
      digest: { type: 'string' },
      project: { type: 'string' },
      query: { type: 'string' },
      permit: { type: 'string', multiple: true },
      required: { type: 'string', multiple: true },
      confirm: { type: 'string' },
      result: { type: 'string' },
      inspect: { type: 'boolean' },
    },
  });
  for (const name of ['state', 'confirm'])
    if (tokens.filter((t) => t.kind === 'option' && t.name === name).length > 1)
      throw Error('Specify each state and confirmation only once');
  for (const name of ['inspect', 'result'])
    if (tokens.filter((t) => t.kind === 'option' && t.name === name).length > 1)
      throw Error('Specify --' + name + ' only once');
  const [command, ...params] = positionals;
  const [a = '', b = '', c = '', d = '', e = '', f = ''] = params;
  const requireArgs = (min: number, max = min, allowed: string[] = []) => {
    if (
      params.length < min ||
      params.length > max ||
      params.some((s) => !s.trim()) ||
      Object.entries(values).some(
        ([k, v]) =>
          k !== 'state' &&
          (!allowed.includes(k) ||
            (Array.isArray(v) ? v.some((s) => !s.trim()) : typeof v === 'string' && !v.trim())),
      )
    )
      throw Error('Invalid arguments. See clinx skills help.');
  };
  if (values.state !== undefined && !values.state.trim()) throw Error('Choose a state directory');
  const state = resolve(
    values.state ?? join(process.env.CLINX_HOME || join(homedir(), '.clinx'), 'skills'),
  );
  const lib = new SkillLibrary(state);
  try {
    const context = { project: values.project, permissions: values.permit };
    switch (command) {
      case 'list':
        requireArgs(0);
        return lib.list();
      case 'import': {
        requireArgs(3, 3, ['commit', 'subdir', 'digest']);
        return lib.import(
          {
            source: a,
            kind: sourceKind.parse(b),
            path: c,
            ...(values.commit ? { commit: values.commit } : {}),
            ...(values.subdir ? { subdir: values.subdir } : {}),
          },
          values.digest,
        );
      }
      case 'group':
        requireArgs(2, 65, ['required']);
        return lib.collection({ name: a, refs: params.slice(1), required: values.required ?? [] });
      case 'decline':
      case 'allow':
        requireArgs(1);
        return lib.setPreference(a, command);
      case 'withdraw':
        requireArgs(2);
        return lib.setPreference(a, 'withdraw', b);
      case 'suggest':
        requireArgs(1, 1, ['project', 'permit']);
        return lib.suggest({ ...context, query: a });
      case 'preview':
      case 'lock': {
        requireArgs(2, 65, [
          'project',
          'permit',
          'query',
          ...(command === 'lock' ? ['confirm'] : []),
        ]);
        const selection = { ...context, task: a, refs: params.slice(1), query: values.query };
        return command === 'lock'
          ? lib.lock(selection, values.confirm ?? '')
          : lib.preview(selection);
      }
      case 'read':
        requireArgs(2, 3);
        return lib.read(a, b, params[2]);
      case 'inspect':
        requireArgs(1);
        return lib.inspect(a);
      case 'export-observations':
        requireArgs(1);
        return lib.exportObservations(a);
      case 'stop-observing':
        requireArgs(1);
        return lib.stopObserving(a);
      case 'forget-observations':
        requireArgs(2, 257, ['confirm']);
        return lib.forgetObservations(
          a,
          params.length === 2 && b === 'all' ? 'all' : params.slice(1),
          values.confirm,
        );
      case 'observe': {
        requireArgs(6, 6, ['result', 'inspect']);
        const observation = observationSchema.parse({
          name: b,
          digest: c,
          host: d,
          kind: e,
          evidence: f,
          result: values.result,
        });
        return values.inspect ? lib.observeAndInspect(a, observation) : lib.observe(a, observation);
      }
      case 'install':
      case 'remove': {
        const n = command === 'install' ? 3 : 2;
        requireArgs(n, n, ['confirm']);
        const request =
          command === 'install' ? { task: a, name: b, host: c } : { name: a, host: b };
        return values.confirm
          ? applyInstallation(lib, request, values.confirm)
          : previewInstallation(lib, request);
      }
      case 'status':
        requireArgs(2);
        return installationStatus(lib, b, a);
      case 'recover':
      case 'cancel':
        requireArgs(3);
        return recoverInstallation(lib, b, a, c, command === 'cancel');
      default:
        throw Error('Unknown skills command. See clinx skills help.');
    }
  } finally {
    lib.close();
  }
}
