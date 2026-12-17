import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { CodexSocket, socketIdentity, type SocketIdentity } from './codex-socket.js';
import { canonical } from './files.js';
import { verifiedResourceSkill } from './install-resource.js';

// Parse only protocol fields necessary for the selected observation. Do not
// return unrelated paths, descriptions, plugin details or native error texts.
const skill = z.object({
  name: z.string().min(1).max(1024),
  path: z.string().min(1).max(8192).refine(isAbsolute),
  enabled: z.boolean(),
  scope: z.enum(['repo', 'user', 'system', 'admin']),
});
const response = z.object({
  data: z
    .array(
      z.object({
        cwd: z.string().max(8192),
        skills: z.array(skill).max(4096),
        errors: z.array(z.unknown()).max(4096),
      }),
    )
    .length(1),
});

export async function readNativeSkillPage(client: CodexSocket, directory: string) {
  const page = response.parse(
    await client.call('skills/list', { cwds: [directory], forceReload: true }),
  ).data[0]!;
  if (page.cwd !== directory) throw new Error('Unexpected native workspace.');
  return page;
}

export function classifyNativeSkill(
  page: Awaited<ReturnType<typeof readNativeSkillPage>>,
  name: string,
  entry: string,
) {
  let state: 'discovered' | 'disabled' | 'not-found' | 'ambiguous' | 'unknown' = 'unknown';
  let issue: string | null = null;
  const matchingNameCount = page.skills.filter((skill) => skill.name === name).length;
  const matches = page.skills.filter((skill) => skill.name === name && skill.path === entry);
  const errorCount = page.errors.length;
  if (errorCount) issue = 'Native discovery reported errors; the complete result is uncertain.';
  else if (matchingNameCount > 1 || page.skills.filter((skill) => skill.path === entry).length > 1)
    state = 'ambiguous';
  else if (matches.length === 1 && matches[0]!.scope === 'repo')
    state = matches[0]!.enabled ? 'discovered' : 'disabled';
  else if (page.skills.some((skill) => skill.path === entry || skill.name === name)) {
    state = 'ambiguous';
    issue = 'The native entry identity or scope differs from the managed Skill.';
  } else state = 'not-found';
  return { state, issue, matchingNameCount, errorCount };
}

export async function observeResourceSkillDiscovery(
  root: string,
  name: unknown,
  endpoint: SocketIdentity,
) {
  const binding = await verifiedResourceSkill(root, name);
  let state: 'discovered' | 'disabled' | 'not-found' | 'ambiguous' | 'unknown' = 'unknown';
  let issue: string | null = null;
  let matchingNameCount = 0;
  let errorCount = 0;
  try {
    const client = await CodexSocket.connect(endpoint);
    try {
      const page = await readNativeSkillPage(client, binding.workspaceRoot);
      ({ state, issue, matchingNameCount, errorCount } = classifyNativeSkill(
        page,
        binding.name,
        binding.entry,
      ));
    } finally {
      client.close();
    }
    if (canonical(await socketIdentity(endpoint.path)) !== canonical(endpoint)) {
      state = 'unknown';
      issue = 'The selected native endpoint changed during observation.';
    }
  } catch {
    state = 'unknown';
    issue = 'The selected native host could not supply a valid bounded Skill discovery result.';
  }
  // The observation cannot bind a stale installation even if the native
  // response looked right. Check the complete local image again.
  try {
    if (canonical(await verifiedResourceSkill(root, name)) !== canonical(binding)) {
      state = 'unknown';
      issue = 'The local Skill binding changed during native discovery.';
    }
  } catch {
    state = 'unknown';
    issue = 'The local Skill files are no longer verified.';
  }
  return {
    ...binding,
    host: 'codex' as const,
    state,
    issue,
    matchingNameCount,
    errorCount,
    observedAt: new Date().toISOString(),
    executed: false as const,
    sessionUse: 'not-checked' as const,
    note: 'This is a point-in-time native metadata observation for this workspace; it does not prove session loading, invocation, applicability, authorization or acceptance.',
  };
}
