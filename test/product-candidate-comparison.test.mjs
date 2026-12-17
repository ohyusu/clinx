import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareCandidateCompositions,
  exactComparisonCandidate,
} from '../dist/product/candidate-comparison.js';

const hash = (value) => value.repeat(64);
function candidate() {
  return {
    id: 'saved-candidate',
    digest: hash('a'),
    requirementRevision: 1,
    sourceRevision: 'source-1',
    artifactRevision: 'artifact-1',
    summary: 'Synthetic saved declaration',
    url: 'https://example.invalid/artifact',
    composition: {
      candidate: { id: 'local-candidate', digest: hash('b') },
      components: [{ id: 'api', title: 'API', dependsOn: [], artifacts: ['document'] }],
      artifacts: [
        {
          id: 'document',
          teamArtifactId: 'upload-one',
          name: 'readme.md',
          mediaType: 'text/markdown',
          size: 12,
          sha256: hash('c'),
          url: 'https://example.invalid/upload-one',
          componentIds: ['api'],
        },
      ],
    },
  };
}
const clone = (value) => structuredClone(value);
function exact(data, overrides = {}) {
  return exactComparisonCandidate(
    { requirementId: 'shared', event: { kind: 'candidate', data } },
    'shared',
    {
      id: data.id,
      digest: data.digest,
      requirementRevision: data.requirementRevision,
      label: 'Saved result',
      ...overrides,
    },
  );
}

test('same-name files with different original IDs remain an addition and removal', () => {
  const before = candidate(),
    after = clone(before);
  after.composition.artifacts[0].id = 'other-document';
  after.composition.components[0].artifacts = ['other-document'];
  const compared = compareCandidateCompositions(exact(before), exact(after));
  assert.equal(compared.kind, 'composition');
  assert.deepEqual(
    compared.files.map(({ id, kind }) => ({ id, kind })),
    [
      { id: 'document', kind: 'removed' },
      { id: 'other-document', kind: 'added' },
    ],
  );
  assert.deepEqual(compared.components[0].changes, ['包含文件']);
});

test('the same original ID with another hash reports content changes and preserves other changed fields', () => {
  const before = candidate(),
    after = clone(before);
  after.composition.artifacts[0].sha256 = hash('d');
  after.composition.artifacts[0].name = 'renamed.md';
  after.composition.artifacts[0].mediaType = 'text/plain';
  const compared = compareCandidateCompositions(exact(before), exact(after));
  assert.equal(compared.files[0].kind, 'content-changed');
  assert.deepEqual(compared.files[0].changes, ['内容摘要', '文件名称', '媒体类型']);
  after.composition.artifacts[0].sha256 = before.composition.artifacts[0].sha256;
  after.composition.artifacts[0].size += 1;
  const sizeOnly = compareCandidateCompositions(exact(before), exact(after));
  assert.equal(sizeOnly.files[0].kind, 'content-changed');
  assert.ok(sizeOnly.files[0].changes.includes('文件大小'));
});

test('new upload UUIDs, locations, outer record identities and reordered sets do not create file changes', () => {
  const before = candidate();
  before.composition.components = [
    { id: 'api', title: 'API', dependsOn: [], artifacts: ['document', 'schema'] },
    { id: 'client', title: 'Client', dependsOn: ['api', 'support'], artifacts: ['document'] },
    { id: 'support', title: 'Support', dependsOn: [], artifacts: ['schema'] },
  ];
  before.composition.artifacts[0].componentIds = ['api', 'client'];
  before.composition.artifacts.push({
    ...before.composition.artifacts[0],
    id: 'schema',
    teamArtifactId: 'upload-schema',
    name: 'schema.json',
    mediaType: 'application/json',
    sha256: hash('e'),
    componentIds: ['api', 'support'],
  });
  const after = clone(before);
  after.id = 'another-record';
  after.digest = hash('f');
  after.artifactRevision = 'another-composition-record';
  after.composition.candidate = { id: 'another-local-record', digest: hash('1') };
  after.composition.components.reverse();
  for (const component of after.composition.components) {
    component.dependsOn.reverse();
    component.artifacts.reverse();
  }
  after.composition.artifacts.reverse();
  for (const file of after.composition.artifacts) {
    file.teamArtifactId += '-uploaded-again';
    file.url += '-new-location';
    file.componentIds.reverse();
  }
  const compared = compareCandidateCompositions(exact(before), exact(after));
  assert.ok(compared.files.every((item) => item.kind === 'same' && !item.changes.length));
  assert.ok(compared.components.every((item) => item.kind === 'same' && !item.changes.length));
});

test('metadata and dependency changes remain distinct from file content changes', () => {
  const before = candidate();
  before.composition.components.push({
    id: 'client',
    title: 'Client',
    dependsOn: ['api'],
    artifacts: ['document'],
  });
  before.composition.artifacts[0].componentIds.push('client');
  const after = clone(before);
  after.composition.components[1].dependsOn = [];
  after.composition.artifacts[0].mediaType = 'text/plain';
  const compared = compareCandidateCompositions(exact(before), exact(after));
  assert.equal(compared.files[0].kind, 'metadata-changed');
  assert.deepEqual(compared.files[0].changes, ['媒体类型']);
  assert.equal(compared.components.find((item) => item.id === 'client').kind, 'changed');
  assert.deepEqual(compared.components.find((item) => item.id === 'client').changes, ['依赖']);
});

test('legacy absence is explicit while malformed or mismatched exact records are rejected', () => {
  const before = candidate(),
    legacy = clone(before);
  delete legacy.composition;
  assert.deepEqual(compareCandidateCompositions(exact(before), exact(legacy)), { kind: 'legacy' });
  assert.deepEqual(compareCandidateCompositions(exact(legacy), exact(before)), { kind: 'legacy' });
  assert.throws(() => exact(before, { digest: hash('0') }), /身份不一致/);
  const malformed = clone(before);
  malformed.composition.artifacts[0].componentIds = ['missing-component'];
  assert.throws(() => exact(malformed), /清单不完整/);
  assert.throws(() => exact({ ...before, composition: null }), /清单不完整/);
});
