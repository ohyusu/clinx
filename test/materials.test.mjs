import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectMaterials } from '../dist/materials.js';
import { canonical, sha256 } from '../dist/files.js';
import { parseTask } from '../dist/schema.js';
import { openWorkspace } from '../dist/workspace.js';
import { resolveContextPolicy } from '../dist/context-policy.js';
import { contract, fixture, json, put } from './helpers.mjs';

const ref = (path, extra = {}) => ({ path, why: 'Original supplied fixture material', ...extra });
async function setup(t, context = [], editConfig) {
  const root = await fixture(editConfig);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = await openWorkspace(root),
    task = parseTask({ ...contract(), context });
  await json(join(root, 'clinx/tasks/change/contract.json'), task);
  return { root: workspace.root, workspace, task };
}
const byDocument = (report, path) => report.documents.find((item) => item.locator.path === path);

test('HTML and GFM materials bind document and image bytes while returning metadata only', async (t) => {
  const s = await setup(t, [ref('docs/requirement.md'), ref('docs/visual.html')]);
  const body =
      '# Private fixture requirement body\n![Screen][screen]\n\n[screen]: <assets/main screen.png> "Screen title"\n',
    html =
      '<p>Private fixture visual body</p><img src="assets/alternate.png?view=one&amp;size=large">';
  await put(join(s.root, 'docs/requirement.md'), body);
  await put(join(s.root, 'docs/visual.html'), html);
  await put(join(s.root, 'docs/assets/main screen.png'), Buffer.from([137, 80, 78, 71, 1, 2, 3]));
  await put(join(s.root, 'docs/assets/alternate.png'), Buffer.from([137, 80, 78, 71, 4, 5, 6]));
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.semanticReview, 'not-performed');
  assert.equal(report.coverage.scope, 'direct-static-links-only');
  assert.equal(report.coverage.documents, 2);
  assert.equal(report.coverage.assets, 2);
  assert.equal(report.truncated, false);
  for (const document of report.documents) {
    assert.equal(document.state, 'local-bytes');
    assert.equal(document.parser, 'gfm-html-static-v1');
    assert.equal(document.assets[0].state, 'local-bytes');
    assert.match(document.assets[0].sha256, /^[a-f0-9]{64}$/);
    assert.equal(document.assets[0].bytes, 7);
  }
  assert.equal(byDocument(report, 'docs/requirement.md').sha256, sha256(body));
  assert.equal(byDocument(report, 'docs/visual.html').sha256, sha256(html));
  assert.deepEqual(byDocument(report, 'docs/requirement.md').assets[0].location, {
    path: 'docs/assets/main screen.png',
  });
  assert.deepEqual(byDocument(report, 'docs/visual.html').assets[0].location, {
    path: 'docs/assets/alternate.png',
  });
  const serialized = JSON.stringify(report);
  assert.doesNotMatch(
    serialized,
    /Private fixture requirement body|Private fixture visual body|<img/,
  );
  assert.doesNotMatch(serialized, /"(?:body|text|content|target|markup|html)":/);
  const { digest, ...binding } = report;
  assert.equal(digest, sha256(canonical(binding)));
});

test('URL-encoded document attachment suffixes preserve local PRD evidence bytes', async (t) => {
  const s = await setup(t, [ref('requirement.md')]);
  await put(
    join(s.root, 'requirement.md'),
    '# Product requirement\n[Visual source](design%2Efig?revision=2)\n[Original spec](spec%2Epdf#page=1)',
  );
  await put(join(s.root, 'design.fig'), 'Local original editable design');
  await put(join(s.root, 'spec.pdf'), '%PDF-local-original-spec');
  const report = await inspectMaterials(s.workspace, s.task);
  assert.deepEqual(
    report.documents[0].assets.map(({ kind, state }) => ({ kind, state })),
    [
      { kind: 'attachment', state: 'local-bytes' },
      { kind: 'attachment', state: 'local-bytes' },
    ],
  );
  assert.deepEqual(
    report.documents[0].assets.map((asset) => asset.location.path),
    ['design.fig', 'spec.pdf'],
  );
  assert.equal(report.documents[0].assets[0].sha256, sha256('Local original editable design'));
});

test('changing only a linked image changes material identity without changing its document bytes', async (t) => {
  const s = await setup(t, [ref('requirement.md')]);
  await put(join(s.root, 'requirement.md'), '# An original requirement\n![Design](design.png)');
  await put(join(s.root, 'design.png'), 'Original supplied image bytes');
  const originalDocument = await fs.readFile(join(s.root, 'requirement.md')),
    before = await inspectMaterials(s.workspace, s.task);
  await put(join(s.root, 'design.png'), 'Revised supplied image bytes');
  const after = await inspectMaterials(s.workspace, s.task);
  assert.deepEqual(await fs.readFile(join(s.root, 'requirement.md')), originalDocument);
  assert.equal(after.documents[0].sha256, before.documents[0].sha256);
  assert.equal(
    after.documents[0].assets[0].locatorDigest,
    before.documents[0].assets[0].locatorDigest,
  );
  assert.notEqual(after.documents[0].assets[0].sha256, before.documents[0].assets[0].sha256);
  assert.notEqual(after.digest, before.digest);
});

test('missing assets, lexical escapes and symlink assets remain distinct gaps', async (t) => {
  const s = await setup(t, [ref('requirement.html')]),
    outside = await setup(t);
  await put(join(outside.root, 'outside.png'), 'Outside image bytes');
  await fs.symlink(join(outside.root, 'outside.png'), join(s.root, 'linked.png'));
  await put(
    join(s.root, 'requirement.html'),
    '<img src="missing.png"><img src="../outside.png"><img src="linked.png">' +
      '<img src="' +
      pathToFileURL(join(outside.root, 'outside.png')).href +
      '">',
  );
  const report = await inspectMaterials(s.workspace, s.task),
    assets = report.documents[0].assets;
  assert.deepEqual(
    assets.map((asset) => asset.state),
    ['missing', 'outside-root', 'unreadable', 'outside-root'],
  );
  for (const asset of assets) {
    assert.equal(Object.hasOwn(asset, 'sha256'), false);
    assert.equal(Object.hasOwn(asset, 'bytes'), false);
  }
  assert.equal(JSON.stringify(report).includes(outside.root), false);
  assert.equal(report.semanticReview, 'not-performed');
});

test('unavailable declared documents are reported without substituting another document', async (t) => {
  const s = await setup(t, [ref('missing.md'), ref('../escaped.md'), ref('linked.md')]),
    outside = await setup(t);
  await put(join(outside.root, 'other.md'), 'An unrelated readable document');
  await fs.symlink(join(outside.root, 'other.md'), join(s.root, 'linked.md'));
  const report = await inspectMaterials(s.workspace, s.task);
  assert.deepEqual(
    report.documents.map((document) => document.state),
    ['missing', 'unreadable', 'unreadable'],
  );
  assert.ok(report.documents.every((document) => document.parser === 'not-run'));
  assert.equal(report.issues.filter((issue) => issue.code === 'document-unavailable').length, 3);
  assert.ok(report.documents.every((document) => document.assets.length === 0));
});

test('remote credentials, queries, fragments and data payloads stay out of metadata and no fetch occurs', async (t) => {
  const s = await setup(t, [ref('requirement.html')]);
  const secrets = [
    'fixtureUser',
    'fixturePass',
    'queryCredential',
    'fragmentCredential',
    'INLINE_FIXTURE_SECRET',
  ];
  await put(
    join(s.root, 'requirement.html'),
    '<img src="https://fixtureUser:fixturePass@assets.example.invalid/image.png?token=queryCredential#fragmentCredential">' +
      '<img src="data:image/svg+xml,INLINE_FIXTURE_SECRET">' +
      '<a href="https://docs.example.invalid/specification?token=queryCredential">Reference</a>',
  );
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    throw new Error('Remote material must not be fetched');
  };
  try {
    const report = await inspectMaterials(s.workspace, s.task),
      assets = report.documents[0].assets,
      serialized = JSON.stringify(report);
    assert.equal(fetches, 0);
    assert.deepEqual(
      assets.map((asset) => asset.state),
      ['remote-unread', 'inline-unreviewed', 'remote-unread'],
    );
    assert.equal(assets[0].host, 'assets.example.invalid');
    assert.equal(assets[0].protocol, 'https');
    assert.equal(assets[2].host, 'docs.example.invalid');
    for (const secret of secrets) assert.equal(serialized.includes(secret), false, secret);
    assert.doesNotMatch(serialized, /https:\/\/|data:image|"target":/);
    assert.ok(assets.every((asset) => /^[a-f0-9]{64}$/.test(asset.locatorDigest)));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an excluded image remains unread even when an included document links to it', async (t) => {
  const s = await setup(t, [
    ref('requirement.md', { role: 'requirement', use: 'include' }),
    ref('private/design.png', { role: 'visual', use: 'exclude' }),
  ]);
  await put(
    join(s.root, 'requirement.md'),
    '# Original requirement\n![Excluded image](private/design.png)',
  );
  await put(join(s.root, 'private/design.png'), 'A deliberately excluded fixture body');
  const policy = await resolveContextPolicy(s.workspace, s.task),
    excluded = join(s.root, 'private/design.png'),
    originalOpen = fs.open;
  let excludedOpens = 0;
  fs.open = async function (path, ...args) {
    if (String(path) === excluded) {
      excludedOpens++;
      throw new Error('Excluded image body was opened');
    }
    return originalOpen.call(this, path, ...args);
  };
  syncBuiltinESMExports();
  try {
    const before = await inspectMaterials(s.workspace, s.task, { policy });
    assert.equal(before.documents.length, 1);
    assert.equal(before.documents[0].assets[0].state, 'excluded');
    assert.equal(Object.hasOwn(before.documents[0].assets[0], 'sha256'), false);
    assert.equal(before.excluded.length, 1);
    await put(excluded, 'A changed excluded body');
    const after = await inspectMaterials(s.workspace, s.task, { policy });
    assert.equal(after.digest, before.digest);
    assert.equal(excludedOpens, 0);
  } finally {
    fs.open = originalOpen;
    syncBuiltinESMExports();
  }
});

test('one physical document keeps both origins and conflicting roles without choosing authority', async (t) => {
  const s = await setup(t, [ref('shared.md', { role: 'requirement' })], (config) => {
    config.context = [
      {
        source: 'main',
        path: 'shared.md',
        description: 'Original shared visual',
        role: 'visual',
        when: ['always'],
      },
    ];
  });
  await put(join(s.root, 'shared.md'), '# Supplied fixture content');
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.documents.length, 1);
  assert.deepEqual(report.documents[0].origins, ['task', 'workspace']);
  assert.deepEqual(report.documents[0].roles, ['requirement', 'visual']);
  assert.equal(report.issues.filter((issue) => issue.code === 'role-conflict').length, 1);
  assert.equal(report.semanticReview, 'not-performed');
  assert.equal(Object.hasOwn(report, 'authority'), false);
});

test('workspace references follow the requested focus and preserve unclassified legacy declarations', async (t) => {
  const s = await setup(t, [ref('requirement.md')], (config) => {
    config.context = [
      { path: 'always.md', description: 'Always applicable fixture', when: ['always'] },
      { path: 'build.md', description: 'Implementation fixture', when: ['build'] },
      { path: 'verify.md', description: 'Verification fixture', when: ['verify'] },
    ];
  });
  for (const name of ['requirement.md', 'always.md', 'build.md', 'verify.md'])
    await put(join(s.root, name), '# Original ' + name);
  const report = await inspectMaterials(s.workspace, s.task, { focus: 'build' });
  assert.equal(report.governed, false);
  assert.deepEqual(
    report.documents.map((document) => document.locator.path),
    ['requirement.md', 'always.md', 'build.md'],
  );
  assert.ok(report.documents.every((document) => document.roles[0] === 'unclassified'));
  assert.equal((await inspectMaterials(s.workspace, s.task)).documents.length, 4);
});

test('document and individual asset byte budgets remain explicit without reading oversized bodies', async (t) => {
  const s = await setup(t, [ref('oversized.md'), ref('requirement.md')]);
  await put(join(s.root, 'oversized.md'), 'x'.repeat(256 * 1024 + 1));
  await put(join(s.root, 'requirement.md'), '![Large image](large.png)');
  const handle = await fs.open(join(s.root, 'large.png'), 'w');
  await handle.truncate(8 * 1024 * 1024 + 1);
  await handle.close();
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.truncated, true);
  assert.equal(byDocument(report, 'oversized.md').state, 'budget-exceeded');
  assert.equal(byDocument(report, 'oversized.md').parser, 'not-run');
  assert.ok(report.issues.some((issue) => issue.code === 'document-budget'));
  assert.equal(byDocument(report, 'requirement.md').assets[0].state, 'budget-exceeded');
  assert.equal(Object.hasOwn(byDocument(report, 'requirement.md').assets[0], 'sha256'), false);
  assert.ok(report.coverage.bytes < 256 * 1024);
});

test('the aggregate byte budget stops additional large assets and counts only inspected bytes', async (t) => {
  const s = await setup(t, [ref('requirement.md')]);
  await put(
    join(s.root, 'requirement.md'),
    Array.from({ length: 4 }, (_, index) => `![Asset ${index}](asset-${index}.png)`).join('\n'),
  );
  for (let index = 0; index < 4; index++) {
    const handle = await fs.open(join(s.root, `asset-${index}.png`), 'w');
    await handle.truncate(8 * 1024 * 1024);
    await handle.close();
  }
  const report = await inspectMaterials(s.workspace, s.task);
  assert.deepEqual(
    report.documents[0].assets.map((asset) => asset.state),
    ['local-bytes', 'local-bytes', 'local-bytes', 'budget-exceeded'],
  );
  assert.equal(report.truncated, true);
  assert.ok(report.coverage.bytes <= 32 * 1024 * 1024);
  assert.equal(report.coverage.bytes, report.documents[0].bytes + 3 * 8 * 1024 * 1024);
});

test('document count is bounded and repeated declarations still merge at the boundary', async (t) => {
  const context = Array.from({ length: 33 }, (_, index) =>
      ref(`document-${index}.md`, { role: 'requirement' }),
    ),
    s = await setup(t, [
      ...context.slice(0, 32),
      ref('document-0.md', { source: 'main', role: 'visual' }),
      context[32],
    ]);
  for (let index = 0; index < 33; index++)
    await put(join(s.root, `document-${index}.md`), '# Original document ' + index);
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.documents.length, 32);
  assert.equal(report.coverage.omittedReferences, 1);
  assert.equal(report.truncated, true);
  assert.deepEqual(byDocument(report, 'document-0.md').roles, ['requirement', 'visual']);
  assert.ok(report.issues.some((issue) => issue.code === 'role-conflict'));
});

test('unsupported formats and malformed UTF-8 retain byte identity without a semantic verdict', async (t) => {
  const s = await setup(t, [ref('visual.pdf'), ref('invalid.md')]);
  await put(join(s.root, 'visual.pdf'), '%PDF-ORIGINAL-SYNTHETIC-FIXTURE');
  await put(join(s.root, 'invalid.md'), Buffer.from([0xff, 0xfe, 0x00, 0x61]));
  const report = await inspectMaterials(s.workspace, s.task);
  for (const document of report.documents) {
    assert.equal(document.state, 'local-bytes');
    assert.equal(document.parser, 'not-supported');
    assert.match(document.sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(document.assets, []);
  }
  assert.ok(report.issues.some((issue) => issue.code === 'format-not-inspected'));
  assert.ok(report.issues.some((issue) => issue.code === 'encoding-not-inspected'));
  assert.equal(report.semanticReview, 'not-performed');
  assert.equal(Object.hasOwn(report, 'complete'), false);
  assert.equal(Object.hasOwn(report, 'accepted'), false);
});

test('inspection covers direct static links only, preserves parser gaps and does not recurse through attachments', async (t) => {
  const s = await setup(t, [ref('requirement.html')]);
  await put(
    join(s.root, 'requirement.html'),
    '<a href="attachment.html">Supplied attachment</a><img src="fallback.png" srcset="other.png 2x"><style>.x{background:url(css.png)}</style>',
  );
  await put(
    join(s.root, 'attachment.html'),
    '<img src="nested-missing.png">NESTED_CONTENT_NOT_RETURNED',
  );
  await put(join(s.root, 'fallback.png'), 'Original fallback bytes');
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.coverage.scope, 'direct-static-links-only');
  assert.equal(report.documents.length, 1);
  assert.equal(report.coverage.assets, 2);
  assert.deepEqual(
    report.documents[0].assets.map((asset) => asset.state),
    ['local-bytes', 'local-bytes'],
  );
  assert.ok(report.issues.some((issue) => issue.code === 'srcset'));
  assert.ok(report.issues.some((issue) => issue.code === 'css-links'));
  assert.doesNotMatch(
    JSON.stringify(report),
    /nested-missing|NESTED_CONTENT_NOT_RETURNED|css\.png|other\.png/,
  );
  assert.equal(report.semanticReview, 'not-performed');
});

test('template material targets do not acquire a false local-byte binding from literal files', async (t) => {
  const s = await setup(t, [ref('requirement.html')]);
  const html =
    '<img src="assets/{{variant}}.png"><img src="assets/${variant}.png"><img src="assets/static.png">';
  await put(join(s.root, 'requirement.html'), html);
  await put(join(s.root, 'assets/{{variant}}.png'), 'Unrendered mustache fixture');
  await put(join(s.root, 'assets/${variant}.png'), 'Unrendered interpolation fixture');
  await put(join(s.root, 'assets/static.png'), 'Actual static asset');
  const report = await inspectMaterials(s.workspace, s.task);
  const assets = report.documents[0].assets;
  assert.deepEqual(
    assets.map((asset) => asset.state),
    ['unsupported', 'unsupported', 'local-bytes'],
  );
  assert.ok(report.issues.some((issue) => issue.code === 'template-target'));
  for (const asset of assets.slice(0, 2)) {
    assert.equal(Object.hasOwn(asset, 'sha256'), false);
    assert.equal(Object.hasOwn(asset, 'bytes'), false);
    assert.equal(Object.hasOwn(asset, 'location'), false);
  }
  assert.equal(assets[2].sha256, sha256('Actual static asset'));
  assert.equal(
    report.coverage.bytes,
    Buffer.byteLength(html) + Buffer.byteLength('Actual static asset'),
  );
  await put(join(s.root, 'assets/{{variant}}.png'), 'Changed unrendered fixture');
  const after = await inspectMaterials(s.workspace, s.task);
  assert.equal(after.digest, report.digest, 'changing an unrendered literal is not a bound input');
});

test('percent-encoded template targets cannot bind to decoded placeholder filenames', async (t) => {
  const s = await setup(t, [ref('requirement.md')]);
  const markdown =
    '# Design\n![Encoded mustache](assets/%7B%7Bvariant%7D%7D.png) ' +
    '![Encoded interpolation](assets/%24%7Bvariant%7D.png) ' +
    '![Static](assets/static.png)';
  await put(join(s.root, 'requirement.md'), markdown);
  await put(join(s.root, 'assets/{{variant}}.png'), 'Unrendered encoded mustache');
  await put(join(s.root, 'assets/${variant}.png'), 'Unrendered encoded interpolation');
  await put(join(s.root, 'assets/static.png'), 'Bound static image');
  const before = await inspectMaterials(s.workspace, s.task);
  const assets = before.documents[0].assets;
  assert.deepEqual(
    assets.map((asset) => asset.state),
    ['unsupported', 'unsupported', 'local-bytes'],
  );
  assert.ok(before.issues.some((issue) => issue.code === 'template-target'));
  for (const asset of assets.slice(0, 2)) {
    assert.equal(Object.hasOwn(asset, 'sha256'), false);
    assert.equal(Object.hasOwn(asset, 'location'), false);
  }
  await put(join(s.root, 'assets/{{variant}}.png'), 'Changed unrendered encoded mustache');
  await put(join(s.root, 'assets/${variant}.png'), 'Changed unrendered encoded interpolation');
  const after = await inspectMaterials(s.workspace, s.task);
  assert.equal(before.digest, after.digest);
  assert.equal(assets[2].sha256, sha256('Bound static image'));
});

test('single-brace template image paths remain unbound even when literal files exist', async (t) => {
  const s = await setup(t, [ref('requirement.html')]);
  await put(
    join(s.root, 'requirement.html'),
    '<img src="assets/{variant}.png"><img src="assets/%7Bsize%7D.png">' +
      '<img src="assets/static.png"><img data-src="assets/lazy.png">',
  );
  await put(join(s.root, 'assets/{variant}.png'), 'Placeholder expression file');
  await put(join(s.root, 'assets/{size}.png'), 'Encoded placeholder expression file');
  await put(join(s.root, 'assets/static.png'), 'Real static asset');
  await put(join(s.root, 'assets/lazy.png'), 'Runtime-loaded image');
  const before = await inspectMaterials(s.workspace, s.task);
  assert.deepEqual(
    before.documents[0].assets.map((asset) => asset.state),
    ['unsupported', 'unsupported', 'local-bytes'],
  );
  assert.ok(before.issues.some((issue) => issue.code === 'template-target'));
  assert.ok(before.issues.some((issue) => issue.code === 'dynamic-attributes'));
  await put(join(s.root, 'assets/{variant}.png'), 'Changed placeholder');
  await put(join(s.root, 'assets/{size}.png'), 'Changed encoded placeholder');
  await put(join(s.root, 'assets/lazy.png'), 'Changed runtime-loaded image');
  const after = await inspectMaterials(s.workspace, s.task);
  assert.equal(after.digest, before.digest);
  assert.equal(after.documents[0].assets[2].sha256, sha256('Real static asset'));
});

test('an HTML base URL prevents guessing local image identity from the declaration path', async (t) => {
  const s = await setup(t, [ref('requirement.html')]);
  await put(
    join(s.root, 'requirement.html'),
    '<base href="https://assets.example.invalid/"><img src="design.png">',
  );
  await put(join(s.root, 'design.png'), 'A local file that is not the browser target');
  const report = await inspectMaterials(s.workspace, s.task),
    asset = report.documents[0].assets[0];
  assert.equal(asset.state, 'unsupported');
  assert.equal(Object.hasOwn(asset, 'sha256'), false);
  assert.equal(Object.hasOwn(asset, 'location'), false);
  assert.ok(report.issues.some((issue) => issue.code === 'base-url'));
});

test('the same relative document and image names stay bound to their declared source roots', async (t) => {
  const s = await setup(
    t,
    [
      ref('docs/requirement.md', { source: 'client', role: 'requirement' }),
      ref('docs/requirement.md', { source: 'service', role: 'reference' }),
    ],
    (config) => {
      config.sources = [
        { id: 'client', path: 'client', inputs: ['src'] },
        { id: 'service', path: 'service', inputs: ['src'] },
      ];
      config.checks = [];
    },
  );
  for (const source of ['client', 'service']) {
    await put(join(s.root, source, 'docs/requirement.md'), '![Scoped image](design.png)');
    await put(join(s.root, source, 'docs/design.png'), source + ' original bytes');
  }
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.documents.length, 2);
  for (const document of report.documents) {
    assert.equal(document.assets[0].state, 'local-bytes');
    assert.deepEqual(document.assets[0].location, {
      source: document.locator.source,
      path: 'docs/design.png',
    });
    assert.equal(document.assets[0].sha256, sha256(document.locator.source + ' original bytes'));
  }
  assert.notEqual(report.documents[0].assets[0].sha256, report.documents[1].assets[0].sha256);
});

test('the material asset budget is shared by all declared documents', async (t) => {
  const s = await setup(t, [ref('first.md'), ref('second.md')]);
  await put(
    join(s.root, 'first.md'),
    Array.from({ length: 100 }, (_, index) => `![First ${index}](first-${index}.png)`).join('\n'),
  );
  await put(
    join(s.root, 'second.md'),
    Array.from({ length: 100 }, (_, index) => `![Second ${index}](second-${index}.png)`).join('\n'),
  );
  const report = await inspectMaterials(s.workspace, s.task);
  assert.equal(report.documents.length, 2);
  assert.equal(report.documents[0].assets.length, 100);
  assert.equal(report.documents[1].assets.length, 28);
  assert.equal(report.coverage.assets, 128);
  assert.equal(report.truncated, true);
  assert.ok(report.issues.some((issue) => issue.code === 'link-limit'));
});
