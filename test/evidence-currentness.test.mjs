import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fixture, put, json, contract } from './helpers.mjs';
import { addEvidence, listEvidence } from '../dist/evidence.js';
import { inspectObservation } from '../dist/review-observations.js';
import { addFeedback, listFeedback } from '../dist/feedback.js';
import { openWorkspace } from '../dist/workspace.js';
import { sha256 } from '../dist/files.js';

async function setup(t) {
  const root = await fs.realpath(
    await fixture((config) => {
      // Configuration changes must be detected through the verification definition,
      // independently of source content hashes.
      config.sources[0].inputs = ['src'];
    }),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await put(join(root, 'capture/observation.txt'), 'Immutable isolated observation');
  const saved = await addEvidence(await openWorkspace(root), 'change', {
    obligations: ['behavior'],
    observedAt: '2026-01-01T00:00:00.000Z',
    observer: 'Synthetic reviewer',
    method: 'manual',
    target: { identity: 'Isolated consumer', revision: 'fixture-build' },
    outcome: 'pass',
    summary: 'Recorded fixture behavior',
    artifacts: [{ path: 'capture/observation.txt', description: 'Isolated fixture bytes' }],
    limitations: ['Synthetic local observation; no remote availability or team acceptance'],
  });
  return {
    root,
    saved,
    artifact: join(root, dirname(saved.path), saved.record.artifacts[0].path),
  };
}

// Pause at the real archive boundary after input capture. No timers, large files,
// execution hooks or production dependency-injection surface are needed.
async function duringArtifact(f, change, inspect) {
  const original = fs.open;
  let injected = false;
  fs.open = async (...args) => {
    if (!injected && args[0] === f.artifact) {
      injected = true;
      await change();
    }
    return original(...args);
  };
  syncBuiltinESMExports();
  try {
    const result = await inspect();
    assert.equal(injected, true, 'The mutation must occur while reading archived evidence');
    return result;
  } finally {
    fs.open = original;
    syncBuiltinESMExports();
  }
}

const mutations = {
  source: async (f) => put(join(f.root, 'src/input.txt'), 'Edited during inspection'),
  task: async (f) =>
    json(join(f.root, 'clinx/tasks/change/contract.json'), {
      ...contract(),
      outcome: 'Changed during inspection',
    }),
  configuration: async (f) => {
    const path = join(f.root, 'clinx.config.json');
    const config = JSON.parse(await fs.readFile(path, 'utf8'));
    config.checks[0].command = [process.execPath, '--version'];
    await json(path, config);
  },
  unreadable: async (f) => fs.unlink(join(f.root, 'clinx/tasks/change/contract.json')),
};

for (const [kind, mutate] of Object.entries(mutations)) {
  test(`observation inspection does not retain a matching binding when ${kind} changes during archive reads`, async (t) => {
    const f = await setup(t);
    const original = await fs.readFile(join(f.root, f.saved.path));
    const result = await duringArtifact(
      f,
      () => mutate(f),
      () => inspectObservation(f.root, 'change', f.saved.record.id),
    );
    const entry = result.records[0];
    assert.equal(entry.localBinding, 'unknown');
    assert.equal(entry.bindingChanges, null);
    assert.equal(entry.integrity, 'intact');
    assert.equal(entry.remoteState, 'not-checked');
    assert.equal(entry.record.observation.outcome, 'pass');
    assert.equal(entry.recordSha256, sha256(original));
    assert.match(entry.reasons.join('\n'), /during observation inspection/);
    assert.deepEqual(await fs.readFile(join(f.root, f.saved.path)), original);
  });
}

test('a later matching binding does not replace an earlier changed inspection basis', async (t) => {
  const f = await setup(t);
  await put(join(f.root, 'src/input.txt'), 'Changed before inspection');
  const result = await duringArtifact(
    f,
    () => put(join(f.root, 'src/input.txt'), 'baseline'),
    () => listEvidence(f.root, 'change', f.saved.record.id),
  );
  assert.equal(result.records[0].localBinding, 'unknown');
  assert.equal(result.records[0].bindingChanges, null);
  assert.equal(result.records[0].integrity, 'intact');
  // A separate stable read may establish applicability; the mixed read may not.
  assert.equal(
    (await listEvidence(f.root, 'change', f.saved.record.id)).records[0].localBinding,
    'matches',
  );
});

test('an unavailable initial binding is not promoted after inputs recover during inspection', async (t) => {
  const f = await setup(t);
  const path = join(f.root, 'clinx/tasks/change/contract.json');
  const original = await fs.readFile(path);
  await fs.unlink(path);
  const result = await duringArtifact(
    f,
    () => put(path, original),
    () => listEvidence(f.root, 'change', f.saved.record.id),
  );
  assert.equal(result.records[0].localBinding, 'unknown');
  assert.equal(result.records[0].bindingChanges, null);
  assert.equal(result.records[0].integrity, 'intact');
});

test('feedback reference inspection cannot support resolution with a mixed source snapshot', async (t) => {
  const f = await setup(t);
  const reference = {
    kind: 'observation',
    id: f.saved.record.id,
    sha256: sha256(await fs.readFile(join(f.root, f.saved.path))),
  };
  await addFeedback(f.root, 'change', {
    id: 'consumer-issue',
    title: 'Inspect the recorded consumer behavior',
    reportedAt: '2026-01-01T00:00:00.000Z',
    reporter: 'Synthetic reviewer',
    target: f.saved.record.observation.target,
    expected: 'Use a current applicable observation',
    actual: 'The observation needs inspection',
    steps: ['Inspect the recorded fixture'],
    references: [reference],
  });
  const result = await duringArtifact(
    f,
    () => mutations.source(f),
    () => listFeedback(f.root, 'change', 'consumer-issue'),
  );
  assert.equal(result.references[0].integrity, 'matches');
  assert.equal(result.references[0].supportsResolution, false);
  assert.match(result.references[0].reason, /local binding: unknown/);
  assert.equal(result.recordedState, 'open');
  assert.equal(result.events.length, 1);
});
