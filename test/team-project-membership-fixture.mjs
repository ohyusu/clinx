// Synthetic records written in the existing formats; never reads or changes a user store.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import { createTeamRequirement, reviseTeamRequirement } from '../dist/team-store.js';

export async function seedLegacyProjectRequirement(
  root,
  credential,
  projectId,
  { id = 'legacy-project-requirement', segmented = false } = {},
) {
  const create = {
    requestId: randomUUID(),
    requirement: {
      id,
      title: '原项目需求',
      outcome: '保留原始记录并继续编辑。',
      acceptance: [{ id: 'preserve-history', text: '历史事件和回执保持原样。' }],
    },
  };
  const revision = {
    requestId: randomUUID(),
    expectedRevision: 1,
    content: {
      title: '原项目需求的已保存修订',
      outcome: '保留原始记录并继续编辑。',
      acceptance: create.requirement.acceptance,
    },
    reason: 'Synthetic historical revision',
  };
  await createTeamRequirement(root, credential, create);
  await reviseTeamRequirement(root, credential, id, revision);
  const path = join(root, 'requirements', id + '.json');
  const record = JSON.parse(await readFile(path, 'utf8'));
  create.requirement.projectId = projectId;
  revision.content.projectId = projectId;
  record.requirement.projectId = projectId;
  for (const [index, input] of [create, revision].entries()) {
    record.events[index].data.content.projectId = projectId;
    record.receipts[index].inputDigest = sha256(
      canonical({
        operation: index === 0 ? 'created' : 'revised',
        requirementId: id,
        input,
      }),
    );
  }
  let history;
  if (segmented) {
    const segment = {
      format: 1,
      requirementId: id,
      previous: null,
      events: record.events,
      receipts: record.receipts,
    };
    const bytes = Buffer.from(JSON.stringify(segment) + '\n');
    const reference = { hash: sha256(bytes), firstSequence: 1, lastSequence: 2 };
    const directory = join(root, 'requirements', '.segments', id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const segmentPath = join(directory, reference.hash + '.json');
    await writeFile(segmentPath, bytes, { mode: 0o600 });
    await writeFile(
      path,
      JSON.stringify({ format: 2, requirement: record.requirement, history: reference }, null, 2) +
        '\n',
      { mode: 0o600 },
    );
    history = { path: segmentPath, bytes, reference };
  } else {
    await writeFile(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  }
  return {
    id,
    path,
    create,
    revision,
    events: record.events,
    receipts: record.receipts,
    bytes: await readFile(path),
    history,
  };
}
