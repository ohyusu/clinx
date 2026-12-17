import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import {
  executeInvestigationRead,
  inspectInvestigationRead,
  parseInvestigationReadPlan,
} from '../dist/investigation-reader.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { investigationReadPlanSchema } from '../dist/schema.js';
import { canonical, sha256 } from '../dist/files.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTask } from '../dist/task.js';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { json, put } from './helpers.mjs';

async function setup(t) {
  const s = await investigationFixture(t);
  await put(join(s.root, 'src/details.txt'), 'Original local producer details.\n');
  const archived = await archiveInvestigation(s),
    origin = await readInvestigationArchive(s.root, 'change', archived.operation),
    expectedTaskDigest = (await readTask(await openWorkspace(s.root), 'change')).taskDigest,
    plan = {
      version: 1,
      kind: 'clinx-investigation-read-plan',
      taskId: 'change',
      basisDigest: origin.report.basisDigest,
      investigation: s.prepared.selection,
      origin: { operation: origin.operation, reportDigest: origin.reportDigest },
      steps: [
        {
          id: 'read-details',
          questionIndices: [0],
          read: { capability: 'local-file', source: 'main', path: 'src/details.txt' },
          requiresDecisions: [],
          basis: [s.citation],
          reason: 'The original declaration names the existing producer.',
          expectedEvidence: 'The literal producer definition.',
          stopWhen: 'Read this single file once within the byte bound.',
        },
      ],
    };
  const input = {
    id: randomUUID(),
    delegation: randomUUID(),
    plan,
    planDigest: sha256(canonical(plan)),
    stepId: 'read-details',
    expectedTaskDigest,
    maximumBytes: 256 * 1024,
  };
  return { ...s, origin, input };
}

function changed(input, mutate) {
  const value = structuredClone(input);
  mutate(value);
  value.planDigest = sha256(canonical(value.plan));
  return value;
}
const location = (s, input = s.input) =>
  join(s.root, '.clinx/investigation-delegations/change', input.delegation, 'reads', input.id);

test('typed plans accept one exact block and reject duplicate identities, omitted dependencies and executable shapes', async (t) => {
  const { input } = await setup(t),
    text = JSON.stringify(input.plan);
  assert.deepEqual(parseInvestigationReadPlan(text), input.plan);
  assert.deepEqual(parseInvestigationReadPlan(JSON.stringify({ ...input.plan, steps: [] })), {
    ...input.plan,
    steps: [],
  });
  assert.deepEqual(
    parseInvestigationReadPlan('```clinx-investigation-read-plan\n' + text + '\n```'),
    input.plan,
  );
  for (const mutate of [
    (p) => p.steps.push(structuredClone(p.steps[0])),
    (p) => p.steps[0].questionIndices.push(0),
    (p) => p.steps[0].requiresDecisions.push(2, 2),
    (p) => delete p.steps[0].requiresDecisions,
    (p) => (p.steps[0].read.capability = 'shell'),
    (p) => (p.steps[0].read.command = ['touch', 'unexpected']),
    (p) => (p.steps[0].read.path = '/absolute'),
    (p) => (p.steps[0].questionIndices = [32]),
    (p) => (p.steps[0].basis = []),
    (p) => (p.steps = Array.from({ length: 17 }, (_, i) => ({ ...p.steps[0], id: 's' + i }))),
  ]) {
    const plan = structuredClone(input.plan);
    mutate(plan);
    assert.equal(investigationReadPlanSchema.safeParse(plan).success, false);
  }
  assert.throws(() => parseInvestigationReadPlan('before\n' + text));
  assert.throws(() => parseInvestigationReadPlan(text + '\n' + text));
  assert.throws(() => parseInvestigationReadPlan('x'.repeat(256 * 1024 + 1)), /limit/);
});

test('a completed local read binds exact request, plan, task, source, target and UTF-8 content without executing project commands', async (t) => {
  const s = await setup(t),
    result = await executeInvestigationRead(s.root, 'change', s.input),
    directory = location(s);
  assert.equal(result.state, 'completed');
  assert.equal(result.content, 'Original local producer details.\n');
  assert.equal(result.receipt.content.sha256, sha256(result.content));
  assert.equal(result.receipt.content.bytes, Buffer.byteLength(result.content));
  assert.equal(result.receipt.planDigest, s.input.planDigest);
  assert.equal(result.receipt.binding.taskDigest, s.input.expectedTaskDigest);
  assert.match(result.receipt.binding.sourceBindingDigest, /^[a-f0-9]{64}$/);
  assert.match(result.receipt.binding.targetBindingDigest, /^[a-f0-9]{64}$/);
  assert.equal(result.requestDigest, result.receipt.requestDigest);
  assert.deepEqual(result.receipt.target, { source: 'main', path: 'src/details.txt' });
  assert.equal((await fs.stat(join(directory, 'request.json'))).mode & 0o777, 0o600);
  assert.equal((await fs.stat(join(directory, 'content.txt'))).mode & 0o777, 0o600);
  assert.equal((await fs.stat(join(directory, 'receipt.json'))).mode & 0o777, 0o600);
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
});

test('completed recovery reads only retained bytes, survives a removed target and rejects same ID with other input', async (t) => {
  const s = await setup(t),
    first = await executeInvestigationRead(s.root, 'change', s.input);
  await fs.unlink(join(s.root, 'src/details.txt'));
  assert.deepEqual(await executeInvestigationRead(s.root, 'change', s.input), first);
  assert.deepEqual(
    await inspectInvestigationRead(s.root, 'change', s.input.delegation, s.input.id),
    first,
  );
  await assert.rejects(
    executeInvestigationRead(s.root, 'change', { ...s.input, maximumBytes: 1 }),
    /different input/,
  );
});

test('request-only recovery remains unknown and never reopens the original file', async (t) => {
  const s = await setup(t);
  await executeInvestigationRead(s.root, 'change', s.input);
  await fs.unlink(join(location(s), 'receipt.json'));
  await fs.unlink(join(location(s), 'content.txt'));
  await fs.unlink(join(s.root, 'src/details.txt'));
  const result = await executeInvestigationRead(s.root, 'change', s.input);
  assert.equal(result.state, 'unknown');
  assert.equal(result.receipt, null);
  assert.equal(result.content, null);
  await assert.rejects(fs.stat(join(location(s), 'receipt.json')), { code: 'ENOENT' });
});

test('concurrent identical reads atomically reserve one request; losers recover without repeating the source read', async (t) => {
  const s = await setup(t),
    target = await fs.realpath(join(s.root, 'src/details.txt')),
    originalOpen = fs.open;
  let opens = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === target) opens++;
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  let results;
  try {
    results = await Promise.all(
      Array.from({ length: 6 }, () => executeInvestigationRead(s.root, 'change', s.input)),
    );
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
  assert.equal(opens, 1, 'archive content recovery does not reopen the original target');
  assert.ok(results.every((result) => ['completed', 'unknown'].includes(result.state)));
  const final = await inspectInvestigationRead(s.root, 'change', s.input.delegation, s.input.id);
  assert.equal(final.state, 'completed');
  assert.equal(new Set(results.map((result) => result.requestDigest)).size, 1);
});

test('wrong plan digest, origin, basis or question binding cannot become a completed read', async (t) => {
  for (const mutation of [
    (v) => (v.planDigest = 'a'.repeat(64)),
    (v) => (v.plan.origin.reportDigest = 'a'.repeat(64)),
    (v) => (v.plan.basisDigest = 'a'.repeat(64)),
    (v) => (v.plan.investigation.digest = 'a'.repeat(64)),
    (v) => (v.plan.steps[0].questionIndices = [31]),
    (v) => (v.expectedTaskDigest = 'a'.repeat(64)),
  ]) {
    const s = await setup(t),
      input = structuredClone(s.input);
    mutation(input);
    if (input.planDigest === s.input.planDigest) input.planDigest = sha256(canonical(input.plan));
    await assert.rejects(executeInvestigationRead(s.root, 'change', input));
    await assert.rejects(fs.stat(join(location(s, input), 'content.txt')), { code: 'ENOENT' });
  }
});

test('an unresolved exact decision blocks dependent reading while an explicit independent local read remains available', async (t) => {
  const s = await setup(t),
    input = changed(s.input, (value) => (value.plan.steps[0].requiresDecisions = [2]));
  const blocked = await executeInvestigationRead(s.root, 'change', input);
  assert.equal(blocked.state, 'failed');
  assert.equal(blocked.receipt.phase, 'basis');
  assert.match(blocked.receipt.error, /unresolved.*decision/);
  await assert.rejects(fs.stat(join(location(s), 'content.txt')), { code: 'ENOENT' });
  assert.equal(
    (await executeInvestigationRead(s.root, 'change', { ...s.input, id: randomUUID() })).state,
    'completed',
  );
});

test('changed citation bytes retain a failed basis receipt and do not read the target', async (t) => {
  const s = await setup(t);
  await put(join(s.root, s.citation.path), 'Changed original basis.');
  await fs.unlink(join(s.root, 'src/details.txt'));
  const result = await executeInvestigationRead(s.root, 'change', s.input);
  assert.equal(result.state, 'failed');
  assert.equal(result.receipt.phase, 'basis');
  assert.match(result.receipt.error, /basis bytes changed/);
  assert.equal(result.content, null);
  await assert.rejects(fs.stat(join(location(s), 'content.txt')), { code: 'ENOENT' });
});

test('excluded targets and descendant paths retain an accurate failure without content', async (t) => {
  const s = await setup(t),
    contractPath = join(s.root, 'clinx/tasks/change/contract.json');
  await json(contractPath, {
    ...s.contract,
    context: [
      {
        path: 'src/details.txt',
        why: 'Excluded from the current investigation.',
        use: 'exclude',
        role: 'reference',
      },
    ],
  });
  const input = {
    ...s.input,
    expectedTaskDigest: (await readTask(await openWorkspace(s.root), 'change')).taskDigest,
  };
  const result = await executeInvestigationRead(s.root, 'change', input);
  assert.equal(result.state, 'failed');
  assert.equal(result.receipt.phase, 'target');
  assert.match(result.receipt.error, /excluded/);
  assert.equal(result.content, null);
});

test('path escapes, symlink targets and directories fail within the original reserved request', async (t) => {
  for (const path of ['../outside-secret.txt', 'src/link.txt', 'src']) {
    const s = await setup(t);
    await fs.symlink(join(s.root, 'src/details.txt'), join(s.root, 'src/link.txt'));
    const input = changed(s.input, (value) => (value.plan.steps[0].read.path = path)),
      result = await executeInvestigationRead(s.root, 'change', input);
    assert.equal(result.state, 'failed', path);
    assert.equal(result.receipt.phase, 'target', path);
    assert.equal(result.content, null, path);
    await assert.rejects(fs.stat(join(location(s, input), 'content.txt')), { code: 'ENOENT' });
  }
});

test('unknown and unselected sources cannot be used through a plan or basis alias', async (t) => {
  const s = await setup(t),
    input = changed(s.input, (value) => (value.plan.steps[0].read.source = 'other'));
  await assert.rejects(executeInvestigationRead(s.root, 'change', input), /outside.*task/);
  const badBasis = changed(s.input, (value) => (value.plan.steps[0].basis[0].source = 'other'));
  const result = await executeInvestigationRead(s.root, 'change', badBasis);
  assert.equal(result.state, 'failed');
  assert.equal(result.receipt.phase, 'basis');
  const configPath = join(s.root, 'clinx.config.json'),
    config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  await put(join(s.root, 'other/details.txt'), 'An unselected source.');
  await json(configPath, {
    ...config,
    sources: [
      ...config.sources,
      { id: 'other', path: 'other', inputs: ['details.txt'], exclude: [] },
    ],
  });
  await json(join(s.root, 'clinx/tasks/change/contract.json'), {
    ...s.contract,
    sources: ['main'],
  });
  const unselected = changed(s.input, (value) => {
    value.id = randomUUID();
    value.plan.steps[0].read = { capability: 'local-file', source: 'other', path: 'details.txt' };
  });
  unselected.expectedTaskDigest = (
    await readTask(await openWorkspace(s.root), 'change')
  ).taskDigest;
  await assert.rejects(executeInvestigationRead(s.root, 'change', unselected), /outside.*task/);
});

test('UTF-8 validation, NUL rejection and byte limits preserve failure receipts; zero-byte text is valid', async (t) => {
  for (const bytes of [Buffer.from([0xc3, 0x28]), Buffer.from('a\0b'), Buffer.alloc(10, 65)]) {
    const s = await setup(t);
    await fs.writeFile(join(s.root, 'src/details.txt'), bytes);
    const result = await executeInvestigationRead(s.root, 'change', {
      ...s.input,
      maximumBytes: bytes.length === 10 ? 9 : 256 * 1024,
    });
    assert.equal(result.state, 'failed');
    assert.equal(result.receipt.phase, 'target');
    assert.equal(result.content, null);
  }
  const s = await setup(t);
  await fs.writeFile(join(s.root, 'src/details.txt'), Buffer.alloc(0));
  const result = await executeInvestigationRead(s.root, 'change', { ...s.input, maximumBytes: 0 });
  assert.equal(result.state, 'completed');
  assert.equal(result.content, '');
  assert.equal(result.receipt.content.bytes, 0);
  assert.equal(result.receipt.content.sha256, sha256(''));
});

async function duringTargetRead(s, mutation) {
  const target = await fs.realpath(join(s.root, 'src/details.txt')),
    originalOpen = fs.open;
  let mutated = false;
  fs.open = async function (path, ...args) {
    const handle = await originalOpen.call(this, path, ...args);
    if (String(path) !== target) return handle;
    const read = handle.read.bind(handle);
    handle.read = async (...readArgs) => {
      const result = await read(...readArgs);
      if (!mutated) {
        mutated = true;
        await mutation();
      }
      return result;
    };
    return handle;
  };
  syncBuiltinESMExports();
  try {
    return await executeInvestigationRead(s.root, 'change', s.input);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
}

test('a file changing during its bounded read is failed rather than archived as current content', async (t) => {
  const s = await setup(t),
    result = await duringTargetRead(s, () =>
      fs.writeFile(join(s.root, 'src/details.txt'), 'A different local value.\n'),
    );
  assert.equal(result.state, 'failed');
  assert.equal(result.receipt.phase, 'target');
  assert.match(result.receipt.error, /changed during reading/);
  assert.equal(result.content, null);
});

test('task and source-binding changes during a read fail rechecking and never commit completed content', async (t) => {
  for (const mutate of [
    async (s) =>
      json(join(s.root, 'clinx/tasks/change/contract.json'), {
        ...s.contract,
        outcome: 'Changed while the original source was being read.',
      }),
    async (s) => {
      const path = join(s.root, 'clinx.config.json'),
        config = JSON.parse(await fs.readFile(path, 'utf8'));
      await json(path, { ...config, name: 'changed-binding' });
    },
  ]) {
    const s = await setup(t),
      result = await duringTargetRead(s, () => mutate(s));
    assert.equal(result.state, 'failed');
    assert.equal(result.receipt.phase, 'recheck');
    assert.match(result.receipt.error, /changed/);
    assert.equal(result.content, null);
  }
});

test('partial or forged retained archives fail inspection without re-reading the original source', async (t) => {
  for (const corruption of [
    'content',
    'receipt',
    'request',
    'missing-content',
    'partial-receipt',
  ]) {
    const s = await setup(t);
    await executeInvestigationRead(s.root, 'change', s.input);
    const directory = location(s);
    await fs.unlink(join(s.root, 'src/details.txt'));
    if (corruption === 'content') await fs.writeFile(join(directory, 'content.txt'), 'forged');
    if (corruption === 'missing-content') await fs.unlink(join(directory, 'content.txt'));
    if (corruption === 'partial-receipt')
      await fs.writeFile(join(directory, 'receipt.json'), '{"state":');
    if (corruption === 'receipt') {
      const receipt = JSON.parse(await fs.readFile(join(directory, 'receipt.json'), 'utf8'));
      await json(join(directory, 'receipt.json'), { ...receipt, requestDigest: 'a'.repeat(64) });
    }
    if (corruption === 'request') {
      const request = JSON.parse(await fs.readFile(join(directory, 'request.json'), 'utf8'));
      await json(join(directory, 'request.json'), { ...request, inputDigest: 'a'.repeat(64) });
    }
    await assert.rejects(
      executeInvestigationRead(s.root, 'change', s.input),
      undefined,
      corruption,
    );
  }
});

test('literal path characters are never interpolated as shell commands', async (t) => {
  const s = await setup(t),
    input = changed(s.input, (value) => {
      delete value.plan.steps[0].read.source;
      value.plan.steps[0].read.path = 'src/$(touch unexpected-execution).txt';
    });
  await put(join(s.root, input.plan.steps[0].read.path), 'Literal file name.');
  const result = await executeInvestigationRead(s.root, 'change', input);
  assert.equal(result.state, 'completed');
  assert.equal(result.content, 'Literal file name.');
  await assert.rejects(fs.stat(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
});

test('only an exact saved decision satisfies a declared decision requirement', async (t) => {
  const s = await setup(t),
    choice = { questionIndex: 2, option: 'preserve' };
  await json(join(s.root, 'clinx/tasks/change/contract.json'), {
    ...s.contract,
    decisions: [
      {
        question: s.questions[2],
        choice: 'Preserve the pending choice',
        basis: canonical({
          kind: 'clinx-investigation-decision',
          version: 1,
          operation: s.origin.operation,
          reportDigest: s.origin.reportDigest,
          ...choice,
        }),
      },
    ],
  });
  const input = changed(s.input, (value) => (value.plan.steps[0].requiresDecisions = [2]));
  input.expectedTaskDigest = (await readTask(await openWorkspace(s.root), 'change')).taskDigest;
  const result = await executeInvestigationRead(s.root, 'change', input);
  assert.equal(result.state, 'completed');
});

test('content persistence failure is retained as failed while a missing receipt stays unknown and is never replayed', async (t) => {
  for (const failedFile of ['content.txt', 'receipt.json']) {
    const s = await setup(t),
      originalLink = fs.link,
      failedTarget = join(
        await fs.realpath(s.root),
        '.clinx/investigation-delegations/change',
        s.input.delegation,
        'reads',
        s.input.id,
        failedFile,
      );
    fs.link = async function (from, to, ...args) {
      if (String(to) === failedTarget)
        throw Object.assign(new Error('Synthetic full disk during ' + failedFile), {
          code: 'ENOSPC',
        });
      return originalLink.call(this, from, to, ...args);
    };
    syncBuiltinESMExports();
    try {
      if (failedFile === 'receipt.json')
        await assert.rejects(executeInvestigationRead(s.root, 'change', s.input), {
          code: 'ENOSPC',
        });
      else {
        const failed = await executeInvestigationRead(s.root, 'change', s.input);
        assert.equal(failed.state, 'failed');
        assert.equal(failed.receipt.phase, 'content');
        assert.match(failed.receipt.error, /full disk/);
      }
    } finally {
      fs.link = originalLink;
      syncBuiltinESMExports();
    }
    await fs.unlink(join(s.root, 'src/details.txt'));
    const recovered = await executeInvestigationRead(s.root, 'change', s.input);
    assert.equal(recovered.state, failedFile === 'receipt.json' ? 'unknown' : 'failed');
    assert.equal(recovered.content, null);
  }
});
