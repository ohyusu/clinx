import { boundedPath, canonical, readJson, sha256 } from './files.js';
import { inspectMaterials } from './materials.js';
import { resolveContextPolicy } from './context-policy.js';
import { openWorkspace } from './workspace.js';
import { taskPath } from './task.js';
import { parseTask } from './schema.js';

/** A bounded read-only inventory, never an acceptance or content-understanding claim. */
export async function reviewMaterials(root: string, id: string) {
  const workspace = await openWorkspace(root);
  const path = await boundedPath(workspace.root, `${taskPath(id)}/contract.json`);
  const original = await readJson(path);
  const task = parseTask(original);
  if (task.id !== id) throw new Error('Task ID does not match its directory');
  const configDigest = sha256(canonical(workspace.config));
  const contractDigest = sha256(canonical(original));
  const policy = await resolveContextPolicy(workspace, task, { sourceScope: 'references' });
  const inspection = await inspectMaterials(workspace, task, { policy });
  const after = await openWorkspace(root);
  if (
    configDigest !== sha256(canonical(after.config)) ||
    contractDigest !==
      sha256(
        canonical(await readJson(await boundedPath(after.root, `${taskPath(id)}/contract.json`))),
      )
  )
    throw new Error(
      'Material declarations changed while reading; read the saved requirement again',
    );
  return { taskId: task.id, configDigest, contractDigest, inspection };
}
