import { ensure } from '../identity.js';
import { catalog, catalogId, roles } from './catalog.js';
import { generate, trust } from './files.js';
import { freeze, form, inspect, close, check } from './service.js';

export const qualificationHelp = [
  'clinx qualify catalog | keygen ID NEW_PRIVATE_FILE | trust POLICY.json',
  'clinx qualify freeze BASE --plan PLAN.json --candidate CANDIDATE.json --key COORDINATOR.pem',
  'clinx qualify form BASE --manifest MANIFEST.json --id INSPECTOR',
  'clinx qualify sign BASE --manifest MANIFEST.json --input FORM.json --root EVIDENCE --key INSPECTOR.pem',
  'clinx qualify seal BASE --manifest MANIFEST.json --root EVIDENCE --report BATCH.json ... --key COORDINATOR.pem',
  'clinx qualify verify BASE --manifest MANIFEST.json --root EVIDENCE [--report BATCH.json ...] [--seal SEAL.json]',
  'BASE means --policy POLICY.json --trust INDEPENDENT_SHA256 --package FILE',
  'Use --json to save structured output. Keep private keys separate. Verification never releases an artifact.',
].join('\n');

export async function qualificationCommand(args: string[]): Promise<unknown> {
  const [kind, ...rest] = args;
  if (!kind || kind === '--help' || kind === 'help') return qualificationHelp;
  if (kind === 'catalog' && !rest.length)
    return {
      catalogId,
      roles,
      requirements: catalog,
      policy: {
        id: 'review-team',
        expires: null,
        authors: [{ id: 'author', publicKey: null }],
        coordinator: { id: 'chair', publicKey: null },
        inspectors: roles.map((role) => ({ id: role, publicKey: null, roles: [role] })),
      },
      plan: {
        id: 'review',
        scope: '',
        component: 'release',
        expires: null,
        combinations: [
          {
            id: 'local',
            environment: '',
            consumer: '',
            data: '',
            binding: null,
            checks: catalog.map((c) => c.id),
          },
        ],
      },
    };
  if (kind === 'keygen' && rest.length === 2) return generate(rest[0]!, rest[1]!);
  if (kind === 'trust' && rest.length === 1) {
    const pinned = await trust(rest[0]!);
    return { id: pinned.policy.id, trust: pinned.digest, expires: pinned.policy.expires };
  }
  const options = new Map<string, string>();
  const reports: string[] = [];
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]!,
      value = rest[i + 1];
    ensure(
      /^--[a-z]+$/.test(flag) && value && !value.startsWith('--') && !options.has(flag),
      'INPUT',
      qualificationHelp,
    );
    if (flag === '--report') reports.push(value);
    else options.set(flag, value);
  }
  ensure(
    reports.length <= 64 && (!reports.length || kind === 'seal' || kind === 'verify'),
    'INPUT',
    qualificationHelp,
  );
  const take = (name: string) => {
    const value = options.get('--' + name);
    ensure(value, 'INPUT', 'Missing --' + name);
    options.delete('--' + name);
    return value;
  };
  const finish = () => ensure(!options.size, 'INPUT', qualificationHelp);
  const base = { policy: take('policy'), trust: take('trust'), package: take('package') };
  if (kind === 'freeze') {
    const p = { ...base, plan: take('plan'), candidate: take('candidate'), key: take('key') };
    finish();
    return freeze(p);
  }
  const session = { ...base, manifest: take('manifest') };
  if (kind === 'form') {
    const id = take('id');
    finish();
    return form({ ...session, id });
  }
  const root = take('root');
  if (kind === 'sign') {
    const p = { ...session, root, input: take('input'), key: take('key') };
    finish();
    return inspect(p);
  }
  if (kind === 'seal') {
    const key = take('key');
    finish();
    return close({ ...session, root, reports, key });
  }
  if (kind === 'verify') {
    const seal = options.has('--seal') ? { seal: take('seal') } : {};
    finish();
    return check({ ...session, root, reports, ...seal });
  }
  throw new Error(qualificationHelp);
}
