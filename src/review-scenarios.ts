import { boundedPath, canonical, readJson, sha256 } from './files.js';
import { openWorkspace } from './workspace.js';
import { reviseTask, taskPath } from './task.js';
import {
  parseTask,
  reviewScenarioInputSchema,
  reviewScenarioSaveSchema,
  validateTask,
} from './schema.js';

async function current(root: string, id: string) {
  const workspace = await openWorkspace(root);
  const original = await readJson(
    await boundedPath(workspace.root, `${taskPath(id)}/contract.json`),
  );
  const task = parseTask(original);
  if (task.id !== id) throw new Error('Task ID does not match its directory');
  return {
    workspace,
    task,
    configDigest: sha256(canonical(workspace.config)),
    contractDigest: sha256(canonical(original)),
  };
}

export async function reviewScenarios(root: string, id: string) {
  const state = await current(root, id);
  return {
    task: state.task,
    configDigest: state.configDigest,
    contractDigest: state.contractDigest,
    executed: false,
  };
}

async function prepare(root: string, id: string, value: unknown) {
  const input = reviewScenarioInputSchema.parse(value),
    state = await current(root, id);
  if (input.expectedConfigDigest !== state.configDigest)
    throw new Error('Workspace configuration changed since inspection; reload before saving');
  if (input.expectedContractDigest !== state.contractDigest)
    throw new Error('Task agreement changed since inspection; reload before saving');
  const { scenarios: previous = [], ...retained } = state.task;
  // An explicit empty list removes the optional declaration. It never invents a
  // plan, removes conditions, or rewrites historical receipts and feedback.
  const next = validateTask(
    { ...retained, ...(input.scenarios.length ? { scenarios: input.scenarios } : {}) },
    state.workspace.config,
  );
  const changes = {
    added: input.scenarios.filter((s) => !previous.some((old) => old.id === s.id)).map((s) => s.id),
    removed: previous
      .filter((s) => !input.scenarios.some((next) => next.id === s.id))
      .map((s) => s.id),
    changed: input.scenarios
      .filter((s) => previous.some((old) => old.id === s.id && canonical(old) !== canonical(s)))
      .map((s) => s.id),
    orderChanged:
      canonical(previous.map((s) => s.id)) !== canonical(input.scenarios.map((s) => s.id)),
  };
  return {
    state,
    input,
    next,
    preview: {
      scenarios: input.scenarios,
      obligations: state.task.obligations ?? [],
      changes,
      unmapped: input.scenarios.filter((s) => !s.obligations.length).map((s) => s.id),
      digest: sha256(canonical(input)),
      executed: false,
    },
  };
}

export async function previewScenarios(root: string, id: string, value: unknown) {
  return (await prepare(root, id, value)).preview;
}

export async function saveScenarios(root: string, id: string, value: unknown) {
  const { expectedPreviewDigest, ...draft } = reviewScenarioSaveSchema.parse(value);
  const { state, input, next, preview } = await prepare(root, id, draft);
  if (expectedPreviewDigest !== preview.digest)
    throw new Error('Scenario draft changed since inspection; preview again before saving');
  return reviseTask(state.workspace, id, next, input.reason, {
    expectedConfigDigest: input.expectedConfigDigest,
    expectedContractDigest: input.expectedContractDigest,
  });
}
