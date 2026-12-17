import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildCandidate, hash } from '../build.mjs';
import { observeCandidate } from '../observe.mjs';
import { startHarness } from './harness.mjs';
import { consumerOracle } from './consumer-oracle.mjs';

export async function prepareSource(directory) {
  const source = join(directory, 'source');
  await mkdir(source, { recursive: true });
  await cp(fileURLToPath(new URL('../app', import.meta.url)), join(source, 'app'), {
    recursive: true,
  });
  return source;
}

export async function repairSource(source) {
  const query = join(source, 'app/service/query.mjs');
  const originalQuery = await readFile(query, 'utf8');
  if (!originalQuery.includes('return items;')) throw new Error('Unexpected source before repair.');
  await writeFile(
    query,
    originalQuery.replace('return items;', 'return items.filter((item) => !item.archived);'),
  );
  const page = join(source, 'app/web/app.mjs');
  const originalPage = await readFile(page, 'utf8');
  if (
    !originalPage.includes('payload.protocol !== 1') ||
    !originalPage.includes('items: payload.items, total: payload.items.length')
  ) {
    throw new Error('Unexpected page source before repair.');
  }
  await writeFile(
    page,
    originalPage
      .replace('payload.protocol !== 1', 'payload.protocol !== 2')
      .replace(
        'items: payload.items, total: payload.items.length',
        'items: payload.records, total: payload.total',
      ),
  );
  await writeFile(
    join(source, 'app/contract.json'),
    JSON.stringify({ webProtocol: 2, serviceProtocol: 2 }, null, 2),
  );
}

export async function runCandidateFlow(directory) {
  const source = await prepareSource(directory);
  const a = await buildCandidate(source, join(directory, 'artifacts'));
  const harness = await startHarness({ webBuild: a, serviceBuild: a });
  const history = [];
  const save = async (name, build) => {
    const observation = await observeCandidate(harness.url, build.manifest);
    const behavior = await consumerOracle(observation, build);
    const entry = { name, observation, behavior };
    const file = join(directory, `${name}.json`);
    await writeFile(file, JSON.stringify(entry, null, 2), { flag: 'wx' });
    history.push(entry);
    return entry;
  };
  try {
    const initial = await save('initial-a', a);
    const feedback = {
      id: randomUUID(),
      candidate: a.manifest.id,
      observation: initial.observation.id,
      components: ['web', 'service'],
      message: 'An archived item is still shown among pending items.',
      expectation: 'Only the draft and review items should be visible, with a count of two.',
      origin: 'example-consumer-oracle',
    };
    const feedbackBytes = JSON.stringify(feedback, null, 2);
    await writeFile(join(directory, 'feedback.json'), feedbackBytes, { flag: 'wx' });
    await repairSource(source);
    const b = await buildCandidate(source, join(directory, 'artifacts'));
    const successor = {
      candidate: b.manifest.id,
      predecessor: a.manifest.id,
      feedback: { id: feedback.id, sha256: hash(feedbackBytes) },
    };
    await writeFile(join(directory, 'successor.json'), JSON.stringify(successor, null, 2), {
      flag: 'wx',
    });
    await save('b-built-a-still-running', b);
    await harness.select({ webBuild: b, serviceBuild: a });
    await save('mixed-web-b-service-a', b);
    await harness.select({
      webBuild: a,
      serviceBuild: b,
      declaredWeb: b.manifest.components.web.artifact,
    });
    await save('metadata-b-web-bytes-a', b);
    await harness.select({ webBuild: b, serviceBuild: b });
    await save('complete-b', b);
    await harness.select({ webBuild: b, serviceBuild: b, restartService: true });
    await save('restarted-b', b);
    await harness.select({ webBuild: a, serviceBuild: a });
    await save('shared-entry-replaced-with-a', b);
    return { a, b, feedback, successor, history, url: harness.url };
  } finally {
    await harness.close();
  }
}
