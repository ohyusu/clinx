import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { messageBodyScript } from '../dist/review-message-body.js';

class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this._text = '';
    this.className = '';
    this.classList = {
      add: (name) => {
        this.className += ' ' + name;
      },
    };
  }
  set innerHTML(_value) {
    throw new Error('HTML injection is not a rendering operation');
  }
  set textContent(value) {
    this.children = [];
    this._text = String(value);
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join('');
  }
  append(...values) {
    for (const value of values) {
      const child =
        typeof value === 'string'
          ? Object.assign(new Element('#text'), { textContent: value })
          : value;
      this.children.push(child);
    }
  }
  replaceChildren(...values) {
    this.children = [];
    this._text = '';
    this.append(...values);
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
}

function reader(locale = 'en') {
  const context = vm.createContext({
    URL,
    location: { origin: 'https://work.example', pathname: '/tasks/change/results' },
    document: { createElement: (tag) => new Element(tag), documentElement: { lang: locale } },
  });
  vm.runInContext(messageBodyScript, context);
  return (value, parent = new Element('div')) => {
    context.parent = parent;
    context.value = value;
    vm.runInContext('renderMessageBody(parent,value)', context);
    return parent;
  };
}
const descendants = (node) => node.children.flatMap((child) => [child, ...descendants(child)]);
const tags = (node, tag) =>
  descendants(node).filter((child) => child.tagName === tag.toUpperCase());

test('real Markdown tokens become semantic readable content without interpreting HTML', () => {
  const fence = String.fromCharCode(96).repeat(3);
  const root = reader()(
    [
      '# Delivery summary',
      '',
      'A **clear** result with *emphasis*, ~~old copy~~ and ' +
        String.fromCharCode(96) +
        'name' +
        String.fromCharCode(96) +
        '.',
      '',
      '- First item',
      '- Second item',
      '',
      '3. Third step',
      '4. Fourth step',
      '',
      '> Review this before continuing.',
      '',
      fence + 'js',
      'const html = "<script>never()</script>";',
      fence,
      '',
      '| Part | State |',
      '| :--- | ---: |',
      '| **UI** | ready |',
    ].join('\n'),
  );
  assert.equal(tags(root, 'h2')[0].textContent, 'Delivery summary');
  assert.deepEqual(
    tags(root, 'strong').map((node) => node.textContent),
    ['clear', 'UI'],
  );
  assert.equal(tags(root, 'em')[0].textContent, 'emphasis');
  assert.equal(tags(root, 'del')[0].textContent, 'old copy');
  assert.equal(tags(root, 'ul')[0].children.length, 2);
  assert.equal(tags(root, 'ol')[0].attributes.get('start'), '3');
  const zeroBased = reader()('0. First index\n1. Next index');
  assert.equal(tags(zeroBased, 'ol')[0].attributes.get('start'), '0');
  assert.deepEqual(
    tags(zeroBased, 'li').map((node) => node.textContent),
    ['First index', 'Next index'],
  );
  assert.equal(tags(root, 'blockquote')[0].textContent, 'Review this before continuing.');
  assert.equal(tags(root, 'pre')[0].children[0].tagName, 'CODE');
  assert.equal(tags(root, 'pre')[0].textContent, 'const html = "<script>never()</script>";');
  assert.equal(tags(root, 'script').length, 0);
  assert.equal(tags(root, 'table').length, 1);
  assert.equal(tags(root, 'th')[0].attributes.get('scope'), 'col');
  assert.equal(tags(root, 'td')[1].dataset.align, 'right');
});

test('HTML and remote images stay visible literal content with no active DOM resources', () => {
  const input =
    '<script>globalThis.compromised=true</script>\n\n<img src="https://evil.example/track" onerror="steal()">\n\n![private chart](https://evil.example/image.png)\n\n<iframe src="https://evil.example"></iframe>';
  const root = reader()(input);
  for (const forbidden of ['script', 'img', 'iframe', 'style', 'svg', 'object', 'embed'])
    assert.equal(tags(root, forbidden).length, 0);
  assert.match(root.textContent, /<script>globalThis.compromised=true<\/script>/);
  assert.match(root.textContent, /!\[private chart\]\(https:\/\/evil.example\/image.png\)/);
  assert.equal(descendants(root).filter((node) => node.src).length, 0);
});

test('links accept explicit web URLs and local paths but reject active, credentialed and ambiguous targets', () => {
  const root = reader()(
    [
      '[External](https://docs.example/guide)',
      '[Local](/tasks/change/results?tab=report#part)',
      '[Relative](../work)',
      '[Document](guides/setup.md)',
      '[Anchor](#part)',
      '[Script](javascript:alert%281%29)',
      '[Data](data:text/html,unsafe)',
      '[File](file:///etc/passwd)',
      '[Mail](mailto:someone@example.com)',
      '[Protocol relative](//evil.example/path)',
      '[Credentialed](https://user:pass@docs.example/path)',
      '[Backslash](https://docs.example%5c@evil.example/path)',
      '[Encoded active](jav%61script:alert%281%29)',
    ].join('\n\n'),
  );
  const links = tags(root, 'a');
  assert.deepEqual(
    links.map((link) => link.href),
    [
      'https://docs.example/guide',
      'https://work.example/tasks/change/results?tab=report#part',
      'https://work.example/tasks/work',
      'https://work.example/tasks/change/guides/setup.md',
      'https://work.example/tasks/change/results#part',
    ],
  );
  assert.equal(links[0].target, '_blank');
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.equal(links[1].target, undefined);
  assert.match(root.textContent, /\[Script\]\(javascript:/);
  assert.match(root.textContent, /\[Protocol relative\]\(\/\/evil/);
});

test('bounded displays preserve source text instead of dropping deeply nested or excessive tokens', () => {
  const render = reader(),
    nested = '> '.repeat(30) + 'Nested text',
    large = 'paragraph\n\n'.repeat(4000);
  const depthFallback = render(nested);
  assert.equal(depthFallback.children.length, 1);
  assert.equal(depthFallback.textContent, nested);
  const nodeFallback = render(large);
  assert.equal(nodeFallback.children.length, 1);
  assert.equal(nodeFallback.textContent, large);
  const truncated = reader('zh-CN')('x'.repeat(70000));
  assert.equal(truncated.children[0].textContent.length, 65536);
  assert.match(truncated.children.at(-1).textContent, /正文显示已截断/);
});

test('reusing a body after clearing it renders the same text and replaces obsolete content', () => {
  const render = reader(),
    root = render('## Ready\n\n**Read** this result.');
  root.replaceChildren();
  render('## Ready\n\n**Read** this result.', root);
  assert.equal(tags(root, 'h3')[0].textContent, 'Ready');
  assert.equal(tags(root, 'strong')[0].textContent, 'Read');
  render('Updated paragraph.', root);
  assert.equal(tags(root, 'h3').length, 0);
  assert.equal(root.textContent, 'Updated paragraph.');
});
