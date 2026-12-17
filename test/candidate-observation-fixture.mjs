import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fixture, contract, json, put } from './helpers.mjs';
import { buildCandidate, hash } from '../examples/candidate-delivery/build.mjs';
import { prepareSource } from '../examples/candidate-delivery/test/flow.mjs';
import { startHarness } from '../examples/candidate-delivery/test/harness.mjs';
import { readCandidate, saveCandidate } from '../dist/experience-candidates.js';

export const header = (record, name) => ({ record, kind: 'header', name });
export const pointer = (record, value) => ({ record, kind: 'json-pointer', pointer: value });
const entrySequence = {
  before: pointer(0, '/entryInstance'),
  consumer: header(1, 'x-entry-instance'),
  after: pointer(5, '/entryInstance'),
};
const serviceSequence = {
  before: pointer(0, '/service/instance'),
  consumer: header(4, 'x-candidate-instance'),
  after: pointer(5, '/service/instance'),
};

export async function setup(t) {
  const root = await fixture((config) => {
    config.sources = [{ id: 'app', path: 'source', inputs: ['app'] }];
    config.checks = [];
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = { ...contract(), sources: ['app'] };
  delete task.obligations;
  delete task.claims;
  delete task.defaultClaim;
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  const source = await prepareSource(root);
  const a = await buildCandidate(source, join(root, 'builds'));
  const harness = await startHarness({ webBuild: a, serviceBuild: a });
  t.after(() => harness.close());
  return { root, source, a, harness };
}

export async function register(root, build, entry, predecessor) {
  const originals = [
    {
      id: 'build',
      path: relative(root, join(build.directory, 'manifest.json')),
      description: 'Original example builder manifest',
    },
  ];
  const artifacts = [];
  for (const [id, file] of [
    ['page', 'web/index.html'],
    ['script', 'web/app.mjs'],
    ['contract', 'contract.json'],
  ]) {
    originals.push({
      id,
      path: relative(root, join(build.directory, file)),
      description: `Built ${file}`,
      expectedSha256: build.manifest.files[file],
    });
    artifacts.push({ id, kind: 'local', original: id });
  }
  artifacts.push({
    id: 'service',
    kind: 'remote',
    namespace: 'example-loaded-service',
    identity: build.manifest.components.service.artifact,
  });
  const input = {
    version: 1,
    id: randomUUID(),
    title: 'Pending items application',
    producer: {
      kind: 'external',
      identity: 'original-test-builder',
      description: 'Explicit local test build',
    },
    components: ['web', 'service'].map((id) => ({
      id,
      title: id === 'web' ? 'Pending items page' : 'Pending items API',
      build: {
        identity: build.manifest.id,
        inputs: [
          {
            source: 'app',
            scope: 'Original test application inputs',
            files: Object.entries(build.manifest.components[id].files).map(([path, sha256]) => ({
              path: `app/${path}`,
              sha256,
            })),
          },
        ],
        configuration: [
          {
            name: 'builder',
            identity: 'example-builder-v1',
            sha256: build.manifest.inputs.builder,
          },
        ],
        records: ['build'],
      },
      artifacts: id === 'web' ? ['page', 'script', 'contract'] : ['service'],
      dependsOn: id === 'web' ? ['service'] : [],
    })),
    originals,
    artifacts,
    entries: [
      {
        id: 'browser',
        kind: 'web',
        title: 'Open pending items',
        url: `${entry}/`,
        components: ['web', 'service'],
      },
    ],
    limitations: ['Local example capture identities are not platform authenticated'],
    ...(predecessor ? { predecessor } : {}),
  };
  await saveCandidate(root, 'change', input);
  const saved = await readCandidate(root, 'change', input.id);
  assert.equal(saved.state, 'available');
  return { id: input.id, digest: saved.digest };
}

export async function observationInput(root, candidate, raw, update) {
  const capture = { version: 1, records: structuredClone(raw.records) };
  if (update) update(capture);
  const id = randomUUID();
  const path = `.clinx/inbox/${id}.json`;
  const bytes = JSON.stringify(capture, null, 2);
  await put(join(root, path), bytes);
  return {
    version: 1,
    id,
    candidate,
    observer: { id: 'original-example-http', version: '1' },
    entry: 'browser',
    capture: { path, expectedSha256: hash(bytes) },
    maxAgeSeconds: 300,
    components: [
      {
        id: 'web',
        instance: structuredClone(entrySequence),
        artifacts: [
          { artifact: 'page', kind: 'body', record: 1 },
          { artifact: 'script', kind: 'body', record: 2 },
          { artifact: 'contract', kind: 'body', record: 3 },
        ],
      },
      {
        id: 'service',
        instance: structuredClone(serviceSequence),
        artifacts: [
          {
            artifact: 'service',
            kind: 'identity',
            before: pointer(0, '/service/artifact'),
            consumer: header(4, 'x-candidate-artifact'),
            after: pointer(5, '/service/artifact'),
          },
        ],
      },
    ],
    routing: {
      ...structuredClone(entrySequence),
      records: capture.records.map((_, index) => header(index, 'x-entry-instance')),
    },
  };
}
