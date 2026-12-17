import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contract, json, put } from './helpers.mjs';
import {
  fingerprint,
  fingerprintWithPlannedConfiguration,
  MAX_TASK_BYTES,
  MAX_TASK_ENTRIES,
} from '../dist/files.js';
import {
  applyWorkspaceDefinition,
  exportWorkspaceDefinition,
  previewWorkspaceDefinition,
} from '../dist/workspace-definition.js';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const definition = () => ({
  version: 1,
  name: 'shared-work',
  sources: [{ id: 'app', inputs: ['src'], exclude: [] }],
  context: [
    {
      source: 'app',
      path: 'guide.md',
      description: 'Original project guide',
      when: ['always'],
    },
  ],
  checks: [
    {
      id: 'unit',
      source: 'app',
      description: 'Original verification method',
      command: ['node', './never-execute.cjs', 'original argument'],
      cwd: '.',
      timeoutMs: 1000,
      sideEffects: 'local',
      result: { format: 'exit-code' },
    },
  ],
});
async function workspace(t, configured = false) {
  const root = await mkdtemp(join(tmpdir(), 'clinx-definition-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await put(join(root, 'checkout/src/app.txt'), 'original implementation');
  await put(join(root, 'checkout/guide.md'), 'original documentation');
  await put(
    join(root, 'checkout/never-execute.cjs'),
    "require('node:fs').writeFileSync('execution-marker', 'must not run');",
  );
  if (configured)
    await json(join(root, 'clinx.config.json'), {
      ...definition(),
      sources: [{ ...definition().sources[0], path: 'checkout' }],
    });
  return root;
}
const request = (value = definition(), expectedConfigDigest = null) => ({
  definition: value,
  bindings: [{ source: 'app', path: 'checkout' }],
  expectedConfigDigest,
  reason: 'Explicitly reuse a reviewed project definition',
});
async function exportedRequest(root) {
  const saved = await exportWorkspaceDefinition(root);
  return request(saved.definition, saved.configDigest);
}
async function apply(root, input) {
  const preview = await previewWorkspaceDefinition(root, input);
  return applyWorkspaceDefinition(root, { ...input, expectedPreviewDigest: preview.digest });
}
async function absent(path) {
  await assert.rejects(lstat(path), { code: 'ENOENT' });
}

test('self-referencing configuration inputs use an explicit plan whose fingerprint matches the written workspace', async (t) => {
  for (const inputs of [['clinx.config.json'], ['checkout/src', 'clinx.config.json'], ['.']]) {
    const root = await workspace(t);
    const value = definition();
    value.sources[0].inputs = inputs;
    value.sources[0].exclude = ['.clinx'];
    value.context[0].path = 'checkout/guide.md';
    value.checks[0].cwd = 'checkout';
    const input = { ...request(value), bindings: [{ source: 'app', path: '.' }] };
    const preview = await previewWorkspaceDefinition(root, input);
    assert.equal(preview.plannedConfiguration.observation, 'planned');
    assert.equal(preview.plannedConfiguration.current, 'absent');
    assert.deepEqual(preview.plannedConfiguration.selectedBySources, ['app']);
    assert.equal(preview.sources[0].plannedConfiguration, true);
    assert.equal(
      preview.plannedConfiguration.digest,
      digest(JSON.stringify(preview.config, null, 2) + '\n'),
    );
    await absent(join(root, 'clinx.config.json'));
    await absent(join(root, '.clinx'));
    if (inputs[0] !== '.')
      await assert.rejects(fingerprint(root, preview.config.sources[0]), { code: 'ENOENT' });
    const saved = await applyWorkspaceDefinition(root, {
      ...input,
      expectedPreviewDigest: preview.digest,
    });
    const actual = await fingerprint(root, preview.config.sources[0]);
    assert.equal(actual.digest, preview.sources[0].digest);
    assert.equal(actual.files, preview.sources[0].files);
    assert.equal(saved.configDigest, preview.plannedConfiguration.digest);
    const retained = (await readFile(join(root, 'clinx.config.json'), 'utf8')) + '\n';
    await put(join(root, 'clinx.config.json'), retained);
    const exported = await exportWorkspaceDefinition(root);
    const unchangedInput = {
      ...request(exported.definition, exported.configDigest),
      bindings: [{ source: 'app', path: '.' }],
    };
    const unchanged = await previewWorkspaceDefinition(root, unchangedInput);
    assert.equal(unchanged.mode, 'unchanged');
    assert.equal(unchanged.plannedConfiguration.digest, digest(retained));
    assert.equal(
      unchanged.sources[0].digest,
      (await fingerprint(root, unchanged.config.sources[0])).digest,
    );
    assert.equal(
      (
        await applyWorkspaceDefinition(root, {
          ...unchangedInput,
          expectedPreviewDigest: unchanged.digest,
        })
      ).unchanged,
      true,
    );
    assert.equal(await readFile(join(root, 'clinx.config.json'), 'utf8'), retained);
  }
});

test('the config plan never supplies another checkout, a missing directory, an excluded explicit input or context content', async (t) => {
  const root = await workspace(t);
  const otherCheckout = request();
  otherCheckout.definition.sources[0].inputs = ['clinx.config.json'];
  await assert.rejects(previewWorkspaceDefinition(root, otherCheckout), { code: 'ENOENT' });
  const missingParent = request();
  missingParent.bindings = [{ source: 'app', path: '.' }];
  missingParent.definition.sources[0].inputs = ['missing/clinx.config.json'];
  missingParent.definition.context = [];
  missingParent.definition.checks = [];
  await assert.rejects(previewWorkspaceDefinition(root, missingParent), { code: 'ENOENT' });
  const excluded = structuredClone(missingParent);
  excluded.definition.sources[0].inputs = ['clinx.config.json'];
  excluded.definition.sources[0].exclude = ['clinx.config.json'];
  await assert.rejects(previewWorkspaceDefinition(root, excluded), /Explicit input is excluded/);
  const missingContext = request();
  missingContext.definition.context = [
    {
      path: 'clinx.config.json',
      description: 'A real context document is required',
      when: ['always'],
    },
  ];
  await assert.rejects(previewWorkspaceDefinition(root, missingContext), { code: 'ENOENT' });
  await absent(join(root, 'clinx.config.json'));
  await absent(join(root, '.clinx'));
  await symlink('checkout/guide.md', join(root, 'clinx.config.json'));
  await assert.rejects(previewWorkspaceDefinition(root, request()), /Symlink/);
});

test('planned configuration selection respects exclusions, modes and the existing fingerprint budgets', async (t) => {
  const root = await workspace(t);
  const value = definition();
  value.sources[0].inputs = ['.'];
  value.sources[0].exclude = ['.clinx', 'clinx.config.json'];
  value.context[0].path = 'checkout/guide.md';
  value.checks[0].cwd = 'checkout';
  const input = { ...request(value), bindings: [{ source: 'app', path: '.' }] };
  const preview = await previewWorkspaceDefinition(root, input);
  assert.deepEqual(preview.plannedConfiguration.selectedBySources, []);
  assert.equal(preview.sources[0].plannedConfiguration, false);
  await applyWorkspaceDefinition(root, { ...input, expectedPreviewDigest: preview.digest });
  assert.equal(
    (await fingerprint(root, preview.config.sources[0])).digest,
    preview.sources[0].digest,
  );
  const exported = await exportWorkspaceDefinition(root);
  const update = {
    ...request(exported.definition, exported.configDigest),
    bindings: [{ source: 'app', path: '.' }],
  };
  update.definition.name = 'reviewed-version';
  const reviewed = await previewWorkspaceDefinition(root, update);
  await chmod(join(root, 'clinx.config.json'), 0o640);
  await assert.rejects(
    applyWorkspaceDefinition(root, { ...update, expectedPreviewDigest: reviewed.digest }),
    /changed since inspection/,
  );
  const fresh = await workspace(t);
  const source = { id: 'app', path: '.', inputs: ['clinx.config.json'], exclude: [] };
  const plan = { workspaceRoot: fresh, bytes: Buffer.from('{}\n'), mode: 0o600 };
  await assert.rejects(
    fingerprintWithPlannedConfiguration(fresh, source, plan, { entries: 0, bytes: MAX_TASK_BYTES }),
    /Task input scope too large/,
  );
  await assert.rejects(
    fingerprintWithPlannedConfiguration(fresh, source, plan, {
      entries: MAX_TASK_ENTRIES,
      bytes: 0,
    }),
    /Task input scope too large/,
  );
  await absent(join(fresh, 'clinx.config.json'));
  await assert.rejects(fingerprint(fresh, source), { code: 'ENOENT' });
});

test('a reviewed definition round-trips across machines with explicit local bindings and no execution', async (t) => {
  const first = await workspace(t, true);
  const second = await workspace(t);
  const firstConfig = JSON.parse(await readFile(join(first, 'clinx.config.json'), 'utf8'));
  firstConfig.$schema = './local-schema.json';
  firstConfig.sources[0].path = join(first, 'checkout');
  await json(join(first, 'clinx.config.json'), firstConfig);
  const exported = await exportWorkspaceDefinition(first);
  assert.equal('path' in exported.definition.sources[0], false);
  assert.equal('$schema' in exported.definition, false);
  assert.equal(JSON.stringify(exported.definition).includes(first), false);
  assert.deepEqual(exported.definition.checks[0].command, definition().checks[0].command);
  const input = request(exported.definition);
  const before = await readdir(second);
  const preview = await previewWorkspaceDefinition(second, input);
  assert.equal(preview.mode, 'create');
  assert.equal(preview.configDigest, null);
  assert.equal(preview.definitionDigest, exported.definitionDigest);
  assert.equal(preview.sources[0].files, 1);
  assert.equal(preview.context[0].state, 'included');
  assert.equal(preview.context[0].digest, digest('original documentation'));
  assert.equal(preview.checks[0].readiness, 'not-checked');
  assert.equal(preview.executed, false);
  assert.deepEqual(await readdir(second), before);
  await absent(join(second, '.clinx'));
  await absent(join(second, 'checkout/execution-marker'));
  const result = await applyWorkspaceDefinition(second, {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  assert.equal(result.created, true);
  assert.equal(result.executed, false);
  const written = await readFile(join(second, 'clinx.config.json'));
  assert.equal(result.configDigest, digest(written));
  assert.equal(JSON.parse(written).sources[0].path, 'checkout');
  assert.equal(
    (await exportWorkspaceDefinition(second)).definitionDigest,
    exported.definitionDigest,
  );
  assert.equal(
    await readFile(join(second, 'checkout/src/app.txt'), 'utf8'),
    'original implementation',
  );
  await absent(join(second, 'checkout/execution-marker'));
  await absent(join(second, 'clinx/tasks'));
  await assert.rejects(
    applyWorkspaceDefinition(second, { ...input, expectedPreviewDigest: preview.digest }),
    /configuration changed since inspection/,
  );
  const current = await exportedRequest(second);
  const unchanged = await apply(second, current);
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.revision, null);
  assert.deepEqual(await readFile(join(second, 'clinx.config.json')), written);
  assert.deepEqual(await readdir(join(second, '.clinx')), []);
});

test('explicit updates retain previous bytes, ownership mode, definition version and accurate command semantics', async (t) => {
  const root = await workspace(t, true);
  const file = join(root, 'clinx.config.json');
  const original = JSON.parse(await readFile(file, 'utf8'));
  original.$schema = './retained-schema.json';
  const previous = JSON.stringify(original, null, 4) + '\n\n';
  await put(file, previous);
  await chmod(file, 0o640);
  const input = await exportedRequest(root);
  input.definition.checks[0].command.push('review-before-sharing=literal-value');
  input.definition.checks[0].sideEffects = 'external';
  input.definition.context[0].description = 'Reviewed guide description';
  const preview = await previewWorkspaceDefinition(root, input);
  assert.deepEqual(preview.changes.checks.changed, ['unit']);
  assert.equal(preview.changes.context, true);
  assert.equal(preview.checks[0].sideEffects, 'external');
  const saved = await applyWorkspaceDefinition(root, {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  const history = JSON.parse(await readFile(join(root, saved.revision), 'utf8'));
  assert.equal(history.phase, 'prepared');
  assert.equal(history.previousText, previous);
  assert.equal(history.definition, preview.definitionDigest);
  const bytes = await readFile(file);
  assert.equal(saved.configDigest, digest(bytes));
  assert.equal(history.nextDigest, saved.configDigest);
  assert.equal(JSON.parse(bytes).$schema, './retained-schema.json');
  assert.equal((await lstat(file)).mode & 0o777, 0o640);
  assert.equal(
    (await exportWorkspaceDefinition(root)).definition.checks[0].command.at(-1),
    'review-before-sharing=literal-value',
  );
  await absent(join(root, 'checkout/execution-marker'));
  await absent(join(root, '.clinx/runs'));
});

test('complete bindings and valid source, context and check references are required before any write', async (t) => {
  const root = await workspace(t);
  const cases = [
    { ...request(), bindings: [] },
    { ...request(), bindings: [{ source: 'unknown', path: 'checkout' }] },
    {
      ...request(),
      bindings: [
        { source: 'app', path: 'checkout' },
        { source: 'app', path: 'checkout' },
      ],
    },
  ];
  const alter = (edit) => {
    const value = definition();
    edit(value);
    return request(value);
  };
  cases.push(
    alter((value) => {
      value.sources[0].path = '/not-portable';
    }),
    alter((value) => {
      value.sources.push({ id: 'missing', inputs: ['src'] });
    }),
    alter((value) => {
      value.sources.push({ ...value.sources[0] });
    }),
    alter((value) => {
      value.sources[0].inputs = ['../outside'];
    }),
    alter((value) => {
      value.context[0].source = 'unknown';
    }),
    alter((value) => {
      value.context[0].path = 'missing.md';
    }),
    alter((value) => {
      value.checks[0].source = 'unknown';
    }),
    alter((value) => {
      value.checks[0].cwd = '../outside';
    }),
    alter((value) => {
      value.checks.push({ ...value.checks[0], id: 'UNIT' });
    }),
    alter((value) => {
      value.checks[0].result = { format: 'junit', from: 'files', paths: ['../report.xml'] };
    }),
  );
  for (const input of cases) await assert.rejects(previewWorkspaceDefinition(root, input));
  const alias = definition();
  alias.sources.push({ id: 'worker', inputs: ['src'], exclude: [] });
  await assert.rejects(
    previewWorkspaceDefinition(root, {
      ...request(alias),
      bindings: [
        { source: 'app', path: 'checkout' },
        { source: 'worker', path: 'checkout' },
      ],
    }),
    /alias/,
  );
  await absent(join(root, 'clinx.config.json'));
  await absent(join(root, '.clinx'));
  await absent(join(root, 'checkout/execution-marker'));
});

test('config bytes, selected inputs, context, task contracts and review reason are fenced by the preview', async (t) => {
  for (const kind of ['configuration', 'source', 'context', 'task', 'reason']) {
    const root = await workspace(t, true);
    const input = await exportedRequest(root);
    input.definition.name = 'reviewed-update';
    const preview = await previewWorkspaceDefinition(root, input);
    if (kind === 'configuration')
      await put(
        join(root, 'clinx.config.json'),
        (await readFile(join(root, 'clinx.config.json'), 'utf8')) + '\n',
      );
    if (kind === 'source')
      await put(join(root, 'checkout/src/app.txt'), 'concurrent implementation');
    if (kind === 'context') await put(join(root, 'checkout/guide.md'), 'concurrent documentation');
    if (kind === 'task')
      await json(join(root, 'clinx/tasks/change/contract.json'), {
        ...contract(),
        sources: ['app'],
      });
    if (kind === 'reason') input.reason = 'A different review decision';
    const bytes = await readFile(join(root, 'clinx.config.json'));
    await assert.rejects(
      applyWorkspaceDefinition(root, { ...input, expectedPreviewDigest: preview.digest }),
      /changed since inspection/,
    );
    assert.deepEqual(await readFile(join(root, 'clinx.config.json')), bytes);
    await absent(join(root, '.clinx/config-revisions'));
  }
});

test('existing tasks keep their declared sources and check references without automatic contract changes', async (t) => {
  const root = await workspace(t, true);
  const taskFile = join(root, 'clinx/tasks/change/contract.json');
  await json(taskFile, contract());
  const implicitBytes = await readFile(taskFile);
  const input = await exportedRequest(root);
  input.definition.sources.push({ id: 'worker', inputs: ['src'], exclude: [] });
  input.bindings.push({ source: 'worker', path: 'worker' });
  await put(join(root, 'worker/src/worker.txt'), 'separate implementation');
  await assert.rejects(previewWorkspaceDefinition(root, input), /implicit sources/);
  assert.deepEqual(await readFile(taskFile), implicitBytes);
  await json(taskFile, { ...contract(), sources: ['app'] });
  const explicitBytes = await readFile(taskFile);
  const preview = await previewWorkspaceDefinition(root, input);
  assert.equal(preview.taskScope.explicit, 1);
  assert.deepEqual(preview.taskScope.implicit, []);
  await applyWorkspaceDefinition(root, { ...input, expectedPreviewDigest: preview.digest });
  assert.deepEqual(await readFile(taskFile), explicitBytes);
  const current = await exportedRequest(root);
  current.bindings.push({ source: 'worker', path: 'worker' });
  const removedCheck = structuredClone(current);
  removedCheck.definition.checks = [];
  await assert.rejects(
    previewWorkspaceDefinition(root, removedCheck),
    /cannot preserve task change.*unknown check/,
  );
  const movedCheck = structuredClone(current);
  movedCheck.definition.checks[0].source = 'worker';
  await assert.rejects(
    previewWorkspaceDefinition(root, movedCheck),
    /check source outside task sources/,
  );
  const removedSource = structuredClone(current);
  removedSource.definition.sources = removedSource.definition.sources.filter(
    (source) => source.id !== 'app',
  );
  removedSource.definition.context = [];
  removedSource.definition.checks[0].source = 'worker';
  removedSource.bindings = [{ source: 'worker', path: 'worker' }];
  await assert.rejects(previewWorkspaceDefinition(root, removedSource), /Unknown task source: app/);
  assert.deepEqual(await readFile(taskFile), explicitBytes);
  await absent(join(root, '.clinx/runs'));
});

test('excluded knowledge remains unread even through broad source selection and conflicting include entries', async (t) => {
  const root = await workspace(t);
  const input = request();
  const excluded = join(root, 'checkout/src/excluded.bin');
  await put(excluded, Buffer.alloc(8 * 1024 * 1024 + 1, 120));
  input.definition.context.push(
    {
      source: 'app',
      path: 'src/excluded.bin',
      description: 'Do not read this file',
      use: 'exclude',
      when: ['always'],
    },
    {
      source: 'app',
      path: 'src/excluded.bin',
      description: 'Exclusion has precedence',
      use: 'include',
      when: ['always'],
    },
  );
  const preview = await previewWorkspaceDefinition(root, input);
  assert.equal(preview.sources[0].files, 1);
  assert.deepEqual(
    preview.context.slice(1).map((item) => [item.state, item.digest]),
    [
      ['excluded', null],
      ['excluded', null],
    ],
  );
  await put(excluded, Buffer.alloc(8 * 1024 * 1024 + 1, 121));
  const saved = await applyWorkspaceDefinition(root, {
    ...input,
    expectedPreviewDigest: preview.digest,
  });
  assert.equal(saved.created, true);
  assert.equal(saved.executed, false);
});

test('invalid configuration, symlinked context and damaged task records remain explicit blockers', async (t) => {
  const invalid = await workspace(t);
  await put(join(invalid, 'clinx.config.json'), '{broken');
  await assert.rejects(previewWorkspaceDefinition(invalid, request()), /Invalid JSON/);
  assert.equal(await readFile(join(invalid, 'clinx.config.json'), 'utf8'), '{broken');
  const linked = await workspace(t);
  await symlink('guide.md', join(linked, 'checkout/link.md'));
  const input = request();
  input.definition.context[0].path = 'link.md';
  await assert.rejects(previewWorkspaceDefinition(linked, input), /Symlink/);
  await absent(join(linked, 'clinx.config.json'));
  const brokenTask = await workspace(t, true);
  await put(join(brokenTask, 'clinx/tasks/change/contract.json'), '{broken');
  const current = await exportedRequest(brokenTask);
  current.definition.name = 'reviewed-update';
  await assert.rejects(
    previewWorkspaceDefinition(brokenTask, current),
    /cannot preserve task change/,
  );
  assert.equal(
    await readFile(join(brokenTask, 'clinx/tasks/change/contract.json'), 'utf8'),
    '{broken',
  );
});
