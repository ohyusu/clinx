import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMaterialLinks } from '../dist/material-links.js';

test('Markdown inline and reference images use GFM semantics and ignore code examples', () => {
  const result = parseMaterialLinks(
    [
      '![Inline design](<visual assets/primary screen.png> "A title with spaces")',
      '![Reference design][visual]',
      '[Download the design](assets/layout.fig "Editable design")',
      '[Read the requirement](https://example.invalid/requirement)',
      '',
      '[visual]: <visual assets/secondary screen.webp> "Another title"',
      '',
      '```markdown',
      '![A code example](not-an-image.png)',
      '<img src="also-not-an-image.png">',
      '```',
      '',
      '`![An inline example](not-a-material.png)`',
    ].join('\n'),
    'markdown',
  );
  assert.deepEqual(
    result.links.map(({ kind, target, attribute, ordinal }) => ({
      kind,
      target,
      attribute,
      ordinal,
    })),
    [
      {
        kind: 'image',
        target: 'visual%20assets/primary%20screen.png',
        attribute: 'img.src',
        ordinal: 1,
      },
      {
        kind: 'image',
        target: 'visual%20assets/secondary%20screen.webp',
        attribute: 'img.src',
        ordinal: 2,
      },
      { kind: 'attachment', target: 'assets/layout.fig', attribute: 'a.href', ordinal: 3 },
      {
        kind: 'reference',
        target: 'https://example.invalid/requirement',
        attribute: 'a.href',
        ordinal: 4,
      },
    ],
  );
  assert.equal(result.truncated, false);
  assert.equal(result.coverage, 'static-supported-links-only');
  assert.deepEqual(result.issues, []);
});

test('raw HTML image attributes are decoded by HTML semantics without normalizing original target values', () => {
  const result = parseMaterialLinks(
    '<picture><source src="small.png"><img src=" folder/a file.png?x=1&amp;y=2 " title="A title"></picture>' +
      '<a href="files/specification.pdf?x=1&amp;y=2">Attachment</a>' +
      '<a href="/download?id=one" download>Download</a>' +
      '<a href="#section">Section</a><a href="   ">Empty</a>',
    'html',
  );
  assert.deepEqual(result.links, [
    { kind: 'image', target: 'small.png', attribute: 'source.src', ordinal: 1 },
    { kind: 'image', target: ' folder/a file.png?x=1&y=2 ', attribute: 'img.src', ordinal: 2 },
    {
      kind: 'attachment',
      target: 'files/specification.pdf?x=1&y=2',
      attribute: 'a.href',
      ordinal: 3,
    },
    { kind: 'attachment', target: '/download?id=one', attribute: 'a.href', ordinal: 4 },
  ]);
});

test('HTML inside Markdown is parsed while escaped markup and fenced content stay text', () => {
  const result = parseMaterialLinks(
    '<img src="visual.png">\n\n&lt;img src="escaped.png"&gt;\n\n~~~html\n<img src="fenced.png">\n~~~',
    'md',
  );
  assert.deepEqual(
    result.links.map((link) => link.target),
    ['visual.png'],
  );
});

test('scripts, templates and conditional content are inert and do not supply fake material links', () => {
  globalThis.__clinxMaterialParserExecuted = false;
  try {
    const secret = 'DO_NOT_ECHO_THIS_FIXTURE_CONTENT';
    const result = parseMaterialLinks(
      '<script>globalThis.__clinxMaterialParserExecuted=true; const s="<img src=script-fake.png>";' +
        secret +
        '</script>' +
        '<template><img src="template-fake.png"><script>throw Error("executed")</script></template>' +
        '<noscript><img src="conditional.png"></noscript>' +
        '<img src="visible.png" onerror="globalThis.__clinxMaterialParserExecuted=true">',
      'html',
    );
    assert.equal(globalThis.__clinxMaterialParserExecuted, false);
    assert.deepEqual(
      result.links.map((link) => link.target),
      ['visible.png'],
    );
    assert.ok(result.issues.some((issue) => issue.code === 'inactive-content'));
    assert.ok(result.issues.some((issue) => issue.code === 'template-content'));
    assert.equal(JSON.stringify(result.issues).includes(secret), false);
  } finally {
    delete globalThis.__clinxMaterialParserExecuted;
  }
});

test('base URLs, CSS URLs and responsive image candidates remain explicit coverage gaps', () => {
  const result = parseMaterialLinks(
    '<base href="https://example.invalid/root/">' +
      '<style>.visual{background:url(css-image.png)}</style>' +
      '<link rel="stylesheet" href="theme.css">' +
      '<div style="background: url(inline-image.png)"></div>' +
      '<img src="fallback.png" srcset="data:image/png;base64,AA== 1x, large.png 2x">',
    'htm',
  );
  assert.deepEqual(
    result.links.map((link) => link.target),
    ['theme.css', 'fallback.png'],
  );
  assert.deepEqual(
    new Set(result.issues.map((issue) => issue.code)),
    new Set(['base-url', 'css-links', 'srcset']),
  );
  assert.equal(
    result.links.some((link) => link.target.includes('AA==')),
    false,
  );
  assert.equal(result.truncated, false);
});

test('embedded documents and media are recorded without evaluating their content', () => {
  const result = parseMaterialLinks(
    '<iframe src="frame.html" srcdoc="&lt;img src=hidden.png&gt;"></iframe>' +
      '<object data="document.pdf"></object><embed src="design.svg">' +
      '<video src="walkthrough.mp4" poster="poster.webp"><source src="alternate.webm"></video>' +
      '<audio><source src="narration.ogg" type="audio/ogg"></audio>',
    'html',
  );
  assert.deepEqual(
    result.links.map(({ kind, target }) => ({ kind, target })),
    [
      { kind: 'attachment', target: 'frame.html' },
      { kind: 'attachment', target: 'document.pdf' },
      { kind: 'attachment', target: 'design.svg' },
      { kind: 'attachment', target: 'walkthrough.mp4' },
      { kind: 'image', target: 'poster.webp' },
      { kind: 'attachment', target: 'alternate.webm' },
      { kind: 'attachment', target: 'narration.ogg' },
    ],
  );
  assert.ok(result.issues.some((issue) => issue.code === 'embedded-document'));
});

test('dynamic and foreign markup cannot silently produce a complete-material claim', () => {
  const result = parseMaterialLinks(
    '<img :src="dynamicImage" src="{{asset}}"><svg><image href="foreign.png"></image></svg>' +
      '<img src="literal.png">',
    'html',
  );
  assert.deepEqual(
    result.links.map((link) => link.target),
    ['{{asset}}', 'literal.png'],
  );
  assert.ok(result.issues.some((issue) => issue.code === 'dynamic-attributes'));
  assert.ok(result.issues.some((issue) => issue.code === 'template-target'));
  assert.ok(result.issues.some((issue) => issue.code === 'foreign-content'));
  assert.equal(result.coverage, 'static-supported-links-only');
});

test('URL-encoded template delimiters still disclose unresolved material targets', () => {
  const result = parseMaterialLinks(
    '<img src="assets/%7B%7Bvariant%7D%7D.png"><img src="assets/%24%7Bvariant%7D.png">' +
      '<img src="assets/static.png">',
    'html',
  );
  assert.equal(result.links.length, 3);
  assert.ok(result.issues.some((issue) => issue.code === 'template-target'));
});

test('single-brace runtime expressions and lazy image attributes cannot appear complete', () => {
  const result = parseMaterialLinks(
    '<img src="assets/{variant}.png"><img src="assets/%7Bsize%7D.png">' +
      '<img data-src="assets/lazy.png"><img src="fallback.png" data-srcset="assets/real.png 2x">' +
      '<source ng-src="assets/ng.png"><img x-bind:src="imageUrl"><img src={runtimeImage}>',
    'html',
  );
  assert.deepEqual(
    result.links.map((link) => link.target),
    ['assets/{variant}.png', 'assets/%7Bsize%7D.png', 'fallback.png', '{runtimeImage}'],
  );
  assert.ok(result.issues.some((issue) => issue.code === 'template-target'));
  assert.ok(result.issues.some((issue) => issue.code === 'dynamic-attributes'));
  assert.equal(result.coverage, 'static-supported-links-only');
});

test('encoded extension of a local design or specification is still a referenced attachment', () => {
  const result = parseMaterialLinks(
    '<a href="assets/visual%2EFIG?preview=1">Design</a>' +
      '<a href="assets/requirement%2epdf#page=1">Specification</a>' +
      '<a href="assets/literal%252Efig">Not an encoded file suffix</a>',
    'html',
  );
  assert.deepEqual(
    result.links.map(({ kind, target }) => ({ kind, target })),
    [
      { kind: 'attachment', target: 'assets/visual%2EFIG?preview=1' },
      { kind: 'attachment', target: 'assets/requirement%2epdf#page=1' },
      { kind: 'reference', target: 'assets/literal%252Efig' },
    ],
  );
});

test('duplicate occurrences retain stable ordinals and download markers classify unknown file names', () => {
  const result = parseMaterialLinks(
    '<a href="requirement">Read</a><img src="same.png"><img src="same.png">' +
      '<a href="/opaque" download="visual">Download</a><a href="UPPER.PDF#page=2">PDF</a>',
    'html',
  );
  assert.deepEqual(
    result.links.map((link) => link.ordinal),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    result.links.map((link) => link.kind),
    ['reference', 'image', 'image', 'attachment', 'attachment'],
  );
});

test('link budget stops inspection with an explicit partial result', () => {
  const result = parseMaterialLinks(
    '<img src="one.png"><img src="two.png"><img src="three.png">',
    'html',
    { maxLinks: 2 },
  );
  assert.deepEqual(
    result.links.map((link) => link.target),
    ['one.png', 'two.png'],
  );
  assert.equal(result.truncated, true);
  assert.ok(result.issues.some((issue) => issue.code === 'link-limit'));
  const exact = parseMaterialLinks('<img src="one.png"><img src="two.png">', 'html', {
    maxLinks: 2,
  });
  assert.equal(
    exact.truncated,
    false,
    'exactly reaching the link count does not invent an omitted link',
  );
});

test('node construction and iterative traversal remain bounded for deeply nested HTML', () => {
  const result = parseMaterialLinks(
    '<div>'.repeat(25_000) + '<img src="too-deep.png">' + '</div>'.repeat(25_000),
    'html',
  );
  assert.equal(result.truncated, true);
  assert.ok(result.inspectedNodes <= 20_000);
  assert.ok(result.issues.some((issue) => issue.code === 'node-limit'));
  assert.deepEqual(result.links, []);
  const partial = parseMaterialLinks(
    '<img src="before.png">' + '<span>x</span>'.repeat(100),
    'html',
    { maxNodes: 12 },
  );
  assert.equal(partial.truncated, true);
  assert.ok(partial.inspectedNodes <= 12);
  assert.equal(partial.links[0].target, 'before.png');
});

test('malformed HTML reports recovery without echoing raw attribute content', () => {
  const result = parseMaterialLinks(
    '<img src="retained.png" src="PRIVATE_FIXTURE_SECRET">',
    'html',
  );
  assert.deepEqual(
    result.links.map((link) => link.target),
    ['retained.png'],
  );
  assert.ok(result.issues.some((issue) => issue.code === 'html-parse-recovery'));
  assert.equal(JSON.stringify(result.issues).includes('PRIVATE_FIXTURE_SECRET'), false);
});

test('unsupported formats and invalid budgets are explicit rather than unbounded fallbacks', () => {
  const unsupported = parseMaterialLinks('![image](file.png)', 'unknown');
  assert.deepEqual(unsupported.links, []);
  assert.equal(unsupported.issues[0].code, 'unsupported-format');
  for (const maxLinks of [0, -1, 129, 1.5, Infinity, NaN])
    assert.throws(() => parseMaterialLinks('', 'html', { maxLinks }), /link limit/);
  for (const maxNodes of [0, -1, 20_001, 1.5, Infinity, NaN])
    assert.throws(() => parseMaterialLinks('', 'html', { maxNodes }), /node limit/);
});
