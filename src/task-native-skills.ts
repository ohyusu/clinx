import { canonical, sha256 } from './files.js';
import { resolveContextPolicy } from './context-policy.js';
import { materialTask, readResourceSnapshot } from './product-materials.js';
import { requireActiveResource } from './product-resource-access.js';
import { buildProductResourceSkillFiles } from './product-resource-skill.js';
import { verifiedResourceSkill } from './install-resource.js';
import { classifyNativeSkill, readNativeSkillPage } from './host-skill-discovery.js';
import { socketIdentity, type CodexSocket } from './codex-socket.js';
import {
  nativeSkillBindingSchema,
  nativeSkillSelectionsSchema,
  type NativeSkillSelection,
  type NativeSkillBinding,
} from './schema.js';

async function taskMethods(root: string, taskId: string) {
  const current = await materialTask(root, taskId);
  const policy = await resolveContextPolicy(current.workspace, current.task, {
    sourceScope: 'references',
  });
  const methods = policy.taskContext.flatMap((ref) => {
    if (
      ref.source ||
      ref.use === 'exclude' ||
      ref.role !== 'method' ||
      ref.material?.source.kind !== 'resource' ||
      ref.material.source.resourceType !== 'skill' ||
      !ref.material.source.skillName
    )
      return [];
    return [
      {
        ref,
        selection: {
          snapshotId: ref.material.snapshotId,
          contentDigest: ref.material.contentDigest,
        },
        source: ref.material.source,
      },
    ];
  });
  return { current, policy, methods };
}

/** Discovery choices are derived from the task's explicit method references;
 * no remote lookup, file projection, Skill body read or native call. */
export async function taskNativeSkillChoices(root: string, taskId: string) {
  const { methods } = await taskMethods(root, taskId);
  const items = methods.slice(0, 64).map(({ selection, source }) => ({
    ...selection,
    name: source.skillName!,
    title: source.name,
    revision: source.revision,
    resourceId: source.resourceId,
    resourceDigest: source.resourceDigest,
  }));
  return { taskId, items, truncated: methods.length > items.length, verified: false as const };
}

async function localBindings(
  root: string,
  taskId: string,
  selections: NativeSkillSelection[],
  checkProvider = true,
) {
  const { current, policy, methods } = await taskMethods(root, taskId);
  const results: NativeSkillBinding[] = [];
  const names = new Set<string>();
  for (const selection of selections) {
    const matching = methods.filter((item) => canonical(item.selection) === canonical(selection));
    if (matching.length !== 1)
      throw new Error('Select an exact non-excluded Skill adopted as a method in this task.');
    const { source } = matching[0]!;
    const snapshot = await readResourceSnapshot(
      current.workspace.root,
      selection.snapshotId,
      selection.contentDigest,
      undefined,
      taskId,
    );
    if (
      !('origin' in snapshot) ||
      snapshot.origin.kind !== 'resource' ||
      canonical(snapshot.origin) !== canonical(source)
    )
      throw new Error('The saved Skill resource identity changed.');
    if (names.has(source.skillName!))
      throw new Error('Two selected resources have the same native Skill name.');
    names.add(source.skillName!);
    // New explicit native use is distinct from historical offline reading.
    // Respect active source/connection governance; do not replace the selected
    // historical bytes with the newest catalog revision.
    if (checkProvider) await requireActiveResource(current.workspace.root, source);
    const expected = buildProductResourceSkillFiles(
      {
        id: source.resourceId,
        revision: source.revision,
        type: source.resourceType,
        skillName: source.skillName,
        ...(source.gitSkillSource ? { gitSkillSource: source.gitSkillSource } : {}),
        description: source.description,
        content: snapshot.content,
        ...(snapshot.skillFiles === undefined ? {} : { skillFiles: snapshot.skillFiles }),
      },
      source.resourceDigest,
    );
    const installed = await verifiedResourceSkill(
      current.workspace.root,
      expected.name,
      policy.excludedFiles,
    );
    const files = expected.entries
      .map(({ path, contents }) => ({
        path: path.slice(expected.name.length + 1),
        sha256: sha256(contents),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const owned = [...installed.files].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    if (
      installed.resourceId !== source.resourceId ||
      installed.revision !== source.revision ||
      installed.resourceDigest !== source.resourceDigest ||
      installed.connectionDigest !== source.connectionDigest ||
      canonical(files) !== canonical(owned)
    )
      throw new Error(
        'Installed Skill does not match the task-selected saved version. Review the exact local version; do not substitute the current catalog.',
      );
    results.push(
      nativeSkillBindingSchema.parse({
        ...selection,
        name: expected.name,
        path: installed.entry,
        resourceId: source.resourceId,
        revision: source.revision,
        resourceDigest: source.resourceDigest,
        connectionDigest: source.connectionDigest,
        imageDigest: installed.imageDigest,
      }),
    );
  }
  // Recheck task and policy after I/O. Local checks are not a sandbox against
  // another same-account process mutating bytes immediately after observation.
  const next = await taskMethods(root, taskId);
  if (
    next.current.contractDigest !== current.contractDigest ||
    next.current.configDigest !== current.configDigest ||
    next.policy.digest !== policy.digest
  )
    throw new Error('Task context changed during Skill preparation.');
  return results;
}

/** Reuse the exact native connection that will receive the ordinary turn.
 * A valid listing is a point-in-time discovery observation, not execution. */
export async function bindTaskNativeSkills(
  root: string,
  taskId: string,
  directory: string,
  value: unknown,
  client: CodexSocket,
) {
  const selected = nativeSkillSelectionsSchema.parse(value);
  const before = await localBindings(root, taskId, selected);
  if (canonical(await socketIdentity(client.identity.path)) !== canonical(client.identity))
    throw new Error('The native endpoint changed before Skill discovery.');
  let page;
  try {
    page = await readNativeSkillPage(client, directory);
  } catch {
    throw new Error('Cannot confirm the selected Skill inputs on the native host.');
  }
  for (const item of before) {
    const result = classifyNativeSkill(page, item.name, item.path);
    if (result.state !== 'discovered')
      throw new Error(
        'Native Skill ' +
          item.name +
          ' is not uniquely enabled in the selected directory (' +
          result.state +
          ').',
      );
  }
  if (
    canonical(await localBindings(root, taskId, selected)) !== canonical(before) ||
    canonical(await socketIdentity(client.identity.path)) !== canonical(client.identity)
  )
    throw new Error('Selected Skill files, task or native endpoint changed during discovery.');
  return before;
}

// Last local recheck after the final native idle and checkout reads.
export async function assertTaskNativeSkillFiles(
  root: string,
  taskId: string,
  value: unknown,
  expected: NativeSkillBinding[],
) {
  if (
    canonical(
      await localBindings(root, taskId, nativeSkillSelectionsSchema.parse(value), false),
    ) !== canonical(expected)
  )
    throw new Error('The reviewed Skill image or task selection changed at dispatch.');
}
