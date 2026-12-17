import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, realpath, rm, symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fixture, contract, json, put, cli } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { readTask } from '../dist/task.js';
import { openWorkspace } from '../dist/workspace.js';
import { hostSourceBinding } from '../dist/host-sessions.js';
import {
  artifactIdentity,
  candidateProducer,
  candidateHistory,
  candidateStore,
  listCandidates,
  previewCandidate,
  readCandidate,
  saveCandidate,
} from '../dist/experience-candidates.js';
import { experienceCandidateInputSchema } from '../dist/schema.js';

async function setup(t) {
  const root = await realpath(await fixture());
  t.after(() => rm(root, { recursive: true, force: true }));
  const task = contract();
  delete task.obligations;
  delete task.claims;
  delete task.defaultClaim;
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  await put(join(root, '.clinx/inbox/build.json'), '{"build":"original-example-A"}');
  await put(join(root, '.clinx/inbox/app.js'), 'export const greeting = "Hello";');
  return root;
}
function input() {
  return {
    version: 1,
    id: randomUUID(),
    title: 'Greeting experience',
    producer: {
      kind: 'external',
      identity: 'original-example-builder',
      description: 'Local build declaration',
    },
    components: [
      {
        id: 'web',
        title: 'Greeting page',
        summary: 'Read the greeting',
        build: {
          identity: 'example-build-A',
          inputs: [
            {
              source: 'main',
              scope: 'Builder-declared application files',
              files: [{ path: 'src/old.js', sha256: 'a'.repeat(64) }],
            },
          ],
          configuration: [{ name: 'runtime', identity: 'example-runtime-v1' }],
          records: ['build-record'],
        },
        artifacts: ['web-module'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'web-module', kind: 'local', original: 'module' }],
    entries: [
      {
        id: 'browser',
        title: 'Open greeting',
        kind: 'web',
        url: 'https://example.test/greeting',
        components: ['web'],
      },
    ],
    originals: [
      {
        id: 'build-record',
        path: '.clinx/inbox/build.json',
        description: 'Original build declaration',
      },
      { id: 'module', path: '.clinx/inbox/app.js', description: 'Built module bytes' },
    ],
    limitations: ['Runtime and business acceptance have not been observed'],
  };
}
async function workProducer(root, value, options = {}) {
  const operation = randomUUID();
  const continuation = 'Original candidate fixture continuation';
  const { taskDigest } = await readTask(await openWorkspace(root), 'change');
  const request = {
    version: 1,
    taskId: 'change',
    input: {
      id: operation,
      session: randomUUID(),
      expectedDigest: 'b'.repeat(64),
      nativeDigest: 'c'.repeat(64),
      locale: 'en',
      focus: 'build',
    },
    createdAt: new Date().toISOString(),
    cwd: root,
    taskDigest,
    sourceBindingDigest: await hostSourceBinding(root, 'change'),
    continuationDigest: sha256(continuation),
    socket: { path: join(root, 'unused.sock'), dev: 1, ino: 1, uid: 501 },
  };
  const path = join(root, '.clinx/browser-host-operations/change', operation);
  await json(join(path, 'request.json'), request);
  await put(join(path, 'continuation.md'), continuation);
  const requestDigest = sha256(canonical(request));
  if (options.ack !== false)
    await json(join(path, 'ack.json'), { requestDigest, turn: 'confirmed-turn' });
  if (options.state)
    await json(join(path, 'result.json'), {
      version: 1,
      id: operation,
      taskId: 'change',
      requestDigest,
      finishedAt: new Date().toISOString(),
      state: options.state,
      turn: 'confirmed-turn',
      error: null,
    });
  value.producer = { kind: 'work', id: operation, requestDigest };
  return { path, request };
}

test('producer lookup returns an exact acknowledgement without asserting live execution', async (t) => {
  const root = await setup(t),
    value = input();
  const { path, request } = await workProducer(root, value);
  const before = await readdir(path);
  const resolved = await candidateProducer(root, 'change', value.producer.id);
  assert.deepEqual(resolved, {
    kind: 'candidate-producer',
    taskId: 'change',
    producer: value.producer,
    turn: 'confirmed-turn',
    state: 'acknowledged',
    executed: false,
  });
  assert.equal(resolved.producer.requestDigest, sha256(canonical(request)));
  const command = cli(root, 'candidate', 'producer', 'change', '--record', value.producer.id);
  assert.equal(command.status, 0, command.err);
  assert.deepEqual(command.out, resolved);
  assert.deepEqual(await readdir(path), before);
  await assert.rejects(readdir(join(root, candidateStore('change'))), /ENOENT/);
  await assert.rejects(readFile(join(path, 'result.json')), /ENOENT/);
});

test('producer lookup rejects a wrong acknowledgement and never repairs its journal', async (t) => {
  const root = await setup(t),
    value = input();
  const { path } = await workProducer(root, value);
  await json(join(path, 'ack.json'), { requestDigest: 'f'.repeat(64), turn: 'different-turn' });
  const before = await readFile(join(path, 'ack.json'));
  await assert.rejects(
    candidateProducer(root, 'change', value.producer.id),
    /acknowledgement binding mismatch/,
  );
  assert.deepEqual(await readFile(join(path, 'ack.json')), before);
  await assert.rejects(readFile(join(path, 'result.json')), /ENOENT/);
});

test('candidate archives without obligations, with build declarations separate from capture-time inputs', async (t) => {
  const root = await setup(t),
    value = input();
  const preview = await previewCandidate(root, 'change', value);
  assert.equal(preview.executed, false);
  assert.equal(preview.trust, 'local-registration-not-attested');
  assert.equal(preview.input.components[0].build.inputs[0].files[0].sha256, 'a'.repeat(64));
  assert.notEqual(preview.capturedInputs.sources[0].digest, 'a'.repeat(64));
  await assert.rejects(
    readFile(join(root, candidateStore('change'), value.id, 'manifest.json')),
    /ENOENT/,
  );
  const saved = await saveCandidate(root, 'change', value, {
    expectedPreviewDigest: preview.digest,
  });
  assert.equal(saved.saved, true);
  assert.equal(saved.alreadySaved, false);
  assert.equal(saved.digest, sha256(await readFile(join(root, saved.path))));
  const read = await readCandidate(root, 'change', value.id);
  assert.equal(read.state, 'available');
  assert.equal(read.digest, saved.digest);
  const artifact = artifactIdentity(read.manifest, 'web-module');
  assert.deepEqual(artifact, {
    kind: 'sha256',
    sha256: sha256('export const greeting = "Hello";'),
    bytes: 32,
  });
  assert.equal((await listCandidates(root, 'change')).acceptance, 'not-assessed');
});

test('an exact acknowledged work can archive while running and preserve attribution after journal removal', async (t) => {
  const root = await setup(t),
    value = input();
  const work = await workProducer(root, value);
  const saved = await saveCandidate(root, 'change', value);
  assert.equal(saved.manifest.work.turn, 'confirmed-turn');
  assert.equal(saved.manifest.work.request.input.id, value.producer.id);
  await rm(work.path, { recursive: true });
  await put(join(root, 'src/input.txt'), 'later implementation');
  assert.equal((await readCandidate(root, 'change', value.id)).state, 'available');
});

test('producer registration rejects unknown, unacknowledged, wrong request and changed task scopes', async (t) => {
  for (const condition of [
    'unknown',
    'unacknowledged',
    'digest',
    'task',
    'source',
    'continuation',
  ]) {
    await t.test(condition, async (t) => {
      const root = await setup(t),
        value = input();
      const work = await workProducer(
        root,
        value,
        condition === 'unknown' ? { state: 'unknown' } : { ack: condition !== 'unacknowledged' },
      );
      if (condition === 'digest') value.producer.requestDigest = 'f'.repeat(64);
      if (condition === 'task') {
        const task = contract();
        delete task.obligations;
        delete task.claims;
        delete task.defaultClaim;
        task.outcome = 'Changed outcome';
        await json(join(root, 'clinx/tasks/change/contract.json'), task);
      }
      if (condition === 'source') {
        const config = JSON.parse(await readFile(join(root, 'clinx.config.json'), 'utf8'));
        config.sources[0].inputs = ['src'];
        await json(join(root, 'clinx.config.json'), config);
      }
      if (condition === 'continuation') await put(join(work.path, 'continuation.md'), 'changed');
      await assert.rejects(saveCandidate(root, 'change', value), /producer/);
    });
  }
});

test('same-ID saves recover the committed archive without rereading changed original inputs', async (t) => {
  const root = await setup(t),
    value = input();
  const saved = await saveCandidate(root, 'change', value);
  await put(join(root, 'src/input.txt'), 'changed source after capture');
  await unlink(join(root, '.clinx/inbox/app.js'));
  const again = await saveCandidate(root, 'change', value);
  assert.equal(again.alreadySaved, true);
  assert.equal(again.digest, saved.digest);
  await assert.rejects(
    saveCandidate(root, 'change', { ...value, title: 'Different' }),
    /different content/,
  );
  await assert.rejects(
    saveCandidate(root, 'change', value, { expectedPreviewDigest: 'f'.repeat(64) }),
    /saved archive/,
  );
});

test('partial candidate archives stay unknown and are never silently completed', async (t) => {
  const root = await setup(t),
    value = input();
  const directory = join(root, candidateStore('change'), value.id);
  await json(join(directory, 'request.json'), value);
  assert.equal((await readCandidate(root, 'change', value.id)).state, 'unknown');
  await assert.rejects(saveCandidate(root, 'change', value), /partial or unknown/);
  assert.deepEqual(await readdir(directory), ['request.json']);
  assert.equal((await readCandidate(root, 'change', randomUUID())).state, 'absent');
});

test('missing request, changed bytes and malformed manifest do not remain available', async (t) => {
  for (const condition of ['request', 'original', 'manifest']) {
    await t.test(condition, async (t) => {
      const root = await setup(t),
        value = input();
      const saved = await saveCandidate(root, 'change', value);
      const directory = dirname(join(root, saved.path));
      if (condition === 'request') await unlink(join(directory, 'request.json'));
      if (condition === 'original')
        await put(join(directory, saved.manifest.originals[1].path), 'different output');
      if (condition === 'manifest')
        await put(join(root, saved.path), '{"secret":"never echo malformed content"');
      const read = await readCandidate(root, 'change', value.id);
      assert.equal(read.state, 'unknown');
      assert.doesNotMatch(JSON.stringify(read), /never echo/);
      await assert.rejects(saveCandidate(root, 'change', value), /partial or unknown/);
    });
  }
});

test('preview guards pin original bytes and capture context before any archive is reserved', async (t) => {
  const root = await setup(t),
    value = input();
  const preview = await previewCandidate(root, 'change', value);
  await put(join(root, '.clinx/inbox/app.js'), 'replaced same path');
  await assert.rejects(
    saveCandidate(root, 'change', value, { expectedPreviewDigest: preview.digest }),
    /changed since preview/,
  );
  assert.equal((await readCandidate(root, 'change', value.id)).state, 'absent');
  value.originals[1].expectedSha256 = preview.originals[1].sha256;
  await assert.rejects(previewCandidate(root, 'change', value), /expected SHA-256/);
});

test('path escapes, symlinks, excluded originals and sources outside task scope are refused', async (t) => {
  for (const condition of ['escape', 'symlink', 'excluded', 'source', 'declaration', 'duplicate']) {
    await t.test(condition, async (t) => {
      const root = await setup(t),
        value = input();
      if (condition === 'escape') value.originals[1].path = '../outside';
      if (condition === 'symlink') {
        await symlink(join(root, '.clinx/inbox/app.js'), join(root, '.clinx/inbox/link.js'));
        value.originals[1].path = '.clinx/inbox/link.js';
      }
      if (condition === 'excluded') {
        const task = contract();
        delete task.obligations;
        delete task.claims;
        delete task.defaultClaim;
        task.context = [{ path: '.clinx/inbox/app.js', why: 'Excluded original', use: 'exclude' }];
        await json(join(root, 'clinx/tasks/change/contract.json'), task);
      }
      if (condition === 'source') value.originals[1].source = 'unselected';
      if (condition === 'declaration')
        value.components[0].build.inputs[0].files[0].path = '../outside';
      if (condition === 'duplicate') value.originals[1].path = '.clinx/inbox/./build.json';
      await assert.rejects(
        previewCandidate(root, 'change', value),
        /escapes|Symlink|excludes|outside|Duplicate/,
      );
    });
  }
});

test('predecessors bind an exact intact manifest and preserve both versions', async (t) => {
  const root = await setup(t),
    first = input();
  const a = await saveCandidate(root, 'change', first);
  const second = input();
  second.predecessor = { id: a.id, digest: a.digest };
  second.components[0].build.identity = 'example-build-B';
  await put(join(root, '.clinx/inbox/app.js'), 'export const greeting = "Welcome";');
  const b = await saveCandidate(root, 'change', second);
  assert.notEqual(b.digest, a.digest);
  assert.equal((await readCandidate(root, 'change', a.id)).state, 'available');
  const wrong = input();
  wrong.predecessor = { id: a.id, digest: b.digest };
  await assert.rejects(saveCandidate(root, 'change', wrong), /predecessor/);
});

test('remote immutable identities remain unverified declarations and no URL is fetched', async (t) => {
  const root = await setup(t),
    value = input();
  value.artifacts = [
    {
      id: 'web-module',
      kind: 'remote',
      namespace: 'original-registry',
      identity: 'sha256:example-object',
      sha256: 'c'.repeat(64),
    },
  ];
  value.entries[0].url = 'https://unreachable.invalid/experience';
  const saved = await saveCandidate(root, 'change', value);
  assert.deepEqual(artifactIdentity(saved.manifest, 'web-module'), {
    kind: 'remote',
    namespace: 'original-registry',
    identity: 'sha256:example-object',
    sha256: 'c'.repeat(64),
  });
  assert.equal(saved.manifest.trust, 'local-registration-not-attested');
});

test('strict candidate models reject promoted verdicts and broken component references', () => {
  for (const change of [
    (value) => {
      value.ready = true;
    },
    (value) => {
      value.accepted = true;
    },
    (value) => {
      value.components[0].build.passed = true;
    },
    (value) => {
      value.components[0].artifacts = ['missing'];
    },
    (value) => {
      value.components[0].dependsOn = ['web'];
    },
    (value) => {
      value.entries[0].components = ['missing'];
    },
    (value) => {
      value.entries[0].url = 'https://user:secret@example.test/';
    },
  ]) {
    const value = input();
    change(value);
    assert.equal(experienceCandidateInputSchema.safeParse(value).success, false);
  }
});

test('bounded candidate index retains intact candidates alongside partial and unsafe entries', async (t) => {
  const root = await setup(t),
    value = input();
  const saved = await saveCandidate(root, 'change', value);
  const partial = randomUUID();
  await put(
    join(root, candidateStore('change'), partial, 'manifest.json'),
    '{"hidden":"do-not-echo"',
  );
  await symlink(
    dirname(join(root, saved.path)),
    join(root, candidateStore('change'), randomUUID()),
  );
  const index = await listCandidates(root, 'change');
  assert.equal(index.records.length, 3);
  assert.equal(index.records.filter((item) => item.state === 'available').length, 1);
  assert.equal(index.records.filter((item) => item.state === 'unknown').length, 2);
  assert.doesNotMatch(JSON.stringify(index), /do-not-echo/);
  assert.equal((await listCandidates(root, 'change', { limit: 1 })).truncated, true);
});

test('candidate navigation keeps exact metadata locators without reading missing artifacts or current inputs', async (t) => {
  const root = await setup(t),
    value = input(),
    saved = await saveCandidate(root, 'change', value);
  await rm(join(root, candidateStore('change'), value.id, 'originals'), { recursive: true });
  await rm(join(root, 'clinx.config.json'));
  await rm(join(root, 'clinx'), { recursive: true });
  const history = await candidateHistory(root, 'change');
  assert.deepEqual(history.issues, []);
  assert.equal(history.truncated, false);
  assert.deepEqual(history.records, [
    {
      reference: { id: value.id, digest: saved.digest },
      title: value.title,
      createdAt: saved.manifest.createdAt,
      producer: { kind: 'external', identity: value.producer.identity },
      components: ['Greeting page'],
      originalIntegrity: 'not-checked',
    },
  ]);
  assert.equal((await readCandidate(root, 'change', value.id)).state, 'unknown');
  assert.doesNotMatch(JSON.stringify(history), /greeting =|https:|capture.*sources/);
});

test('candidate navigation rejects changed declarations, wrong task identities and unsafe metadata', async (t) => {
  for (const condition of ['request', 'task', 'digest', 'symlink', 'invalid', 'oversized']) {
    await t.test(condition, async (t) => {
      const root = await setup(t),
        value = input(),
        saved = await saveCandidate(root, 'change', value),
        directory = dirname(join(root, saved.path));
      if (condition === 'request')
        await json(join(directory, 'request.json'), { ...value, title: 'Changed declaration' });
      if (condition === 'task')
        await json(join(root, saved.path), { ...saved.manifest, taskId: 'another' });
      if (condition === 'digest')
        await json(join(root, saved.path), { ...saved.manifest, previewDigest: 'f'.repeat(64) });
      if (condition === 'symlink') {
        await put(join(root, 'outside.json'), await readFile(join(root, saved.path)));
        await unlink(join(root, saved.path));
        await symlink(join(root, 'outside.json'), join(root, saved.path));
      }
      if (condition === 'invalid') await put(join(root, saved.path), '{"secret":"do-not-echo"');
      if (condition === 'oversized') await put(join(root, saved.path), 'x'.repeat(256 * 1024 + 1));
      const history = await candidateHistory(root, 'change');
      assert.equal(history.records.length, 0);
      assert.equal(history.issues.length, 1);
      assert.doesNotMatch(JSON.stringify(history), /do-not-echo|outside.json/);
    });
  }
});

test('candidate navigation has shared metadata and entry budgets with visible truncation', async (t) => {
  const root = await setup(t);
  for (let i = 0; i < 8; i++) {
    const value = input();
    value.limitations = Array.from({ length: 60 }, () => 'large declaration '.repeat(100));
    await saveCandidate(root, 'change', value);
  }
  const history = await candidateHistory(root, 'change');
  assert.equal(history.truncated, true);
  assert.ok(history.records.length > 0 && history.records.length < 8);
  assert.ok(history.issues.length > 0);
  const small = await setup(t);
  for (let i = 0; i < 33; i++) await saveCandidate(small, 'change', input());
  const entries = await candidateHistory(small, 'change');
  assert.equal(entries.records.length, 32);
  assert.equal(entries.truncated, true);
  assert.deepEqual(entries.issues, []);
});

test('candidate navigation retains a root read failure instead of claiming no results', async (t) => {
  const root = await setup(t);
  const value = input();
  await saveCandidate(root, 'change', value);
  const original = join(root, candidateStore('change'));
  await rm(original, { recursive: true });
  await symlink(join(root, '.clinx/inbox'), original);
  const history = await candidateHistory(root, 'change');
  assert.deepEqual(history.records, []);
  assert.equal(history.issues.length, 1);
  assert.match(history.issues[0].error, /unavailable or unsafe/);
});
