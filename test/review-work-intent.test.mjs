import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { workIntentScript, workIntentHtml } from '../dist/review-work-intent-ui.js';

function display(locale = 'en') {
  const nodes = new Map();
  const get = (id) => {
    if (!nodes.has(id))
      nodes.set(id, {
        textContent: '',
        hidden: true,
        open: false,
        set innerHTML(_) {
          throw Error('Untrusted text must remain literal');
        },
      });
    return nodes.get(id);
  };
  const context = vm.createContext({
    $: get,
    zh: locale === 'zh-CN',
    fetch() {
      throw Error('Display must not request or send work');
    },
  });
  vm.runInContext(workIntentScript, context);
  return {
    get,
    render: (data) => {
      context.data = data;
      vm.runInContext('renderWorkIntent(data)', context);
    },
  };
}

const selected = (focus, overrides = {}) => ({
  focus,
  selectedScenario: { id: 'consumer-path' },
  summary: { focus, next: 'Earlier whole-task deployment guidance <literal>', inputsChanged: true },
  snapshot: {
    selectedScenario: { scenario: { id: 'consumer-path', title: 'Read an empty list <literal>' } },
  },
  ...overrides,
});

test('selected scenario intent leads with its title and focus while old task guidance stays collapsed in both languages', () => {
  for (const locale of ['en', 'zh-CN']) {
    const ui = display(locale);
    const expectations =
      locale === 'en'
        ? {
            discover: /real entry, version, environment and data/,
            contract: /expected behavior, relevant states/,
            build: /current task mode and authorization/,
            verify: /actual behavior against its expected results/,
            learn: /verified findings, limitations/,
          }
        : {
            discover: /真实入口、版本、环境和数据/,
            contract: /预期行为、相关状态/,
            build: /当前任务模式与已有授权/,
            verify: /实际表现与预期结果/,
            learn: /已验证的发现、限制/,
          };
    for (const [focus, expected] of Object.entries(expectations)) {
      ui.get('work-intent-more').open = true;
      ui.render(selected(focus));
      assert.equal(ui.get('work-intent').hidden, false);
      assert.equal(ui.get('work-intent-stage').textContent, 'Read an empty list <literal>');
      assert.match(ui.get('work-intent-next').textContent, expected);
      assert.doesNotMatch(
        ui.get('work-intent-next').textContent,
        /deployment guidance|consumer-path/,
      );
      assert.equal(ui.get('work-intent-more').open, false);
      assert.equal(ui.get('work-intent-more').hidden, false);
      assert.match(
        ui.get('work-intent-more-label').textContent,
        locale === 'en' ? /Earlier task guidance.*reference only/ : /此前全任务记录（仅供参考）/,
      );
      assert.match(
        ui.get('work-intent-full').textContent,
        /Earlier whole-task deployment guidance <literal>/,
      );
      assert.match(
        ui.get('work-intent-full').textContent,
        locale === 'en' ? /not this scenario request/ : /不是本次场景工作要求/,
      );
      assert.match(
        ui.get('work-intent-drift').textContent,
        locale === 'en' ? /this scenario/ : /此场景/,
      );
    }
    assert.match(workIntentHtml(locale), /id="work-intent-more-label"/);
  }
});

test('locator-only or mismatched scenario titles use a human label instead of raw identifiers and do not invent old guidance', () => {
  for (const locale of ['en', 'zh-CN']) {
    const ui = display(locale);
    for (const snapshot of [
      null,
      { selectedScenario: { scenario: { id: 'another-scene', title: 'Wrong title' } } },
      { selectedScenario: { scenario: { id: 'consumer-path', title: '' } } },
    ]) {
      ui.render(selected('discover', { snapshot, summary: undefined }));
      assert.equal(
        ui.get('work-intent-stage').textContent,
        locale === 'en' ? 'Selected scenario' : '所选场景',
      );
      assert.equal(ui.get('work-intent-more').hidden, true);
      assert.equal(ui.get('work-intent-full').textContent, '');
      assert.equal(ui.get('work-intent-drift').hidden, true);
      assert.doesNotMatch(ui.get('work-intent-stage').textContent, /consumer-path|Wrong title/);
    }
  }
});

test('switching out of a selected scenario restores ordinary guidance and failed reads clear the main description', () => {
  const ui = display();
  ui.render(selected('discover'));
  ui.render({ summary: { focus: 'verify', outcome: 'Current task outcome', next: null } });
  assert.equal(ui.get('work-intent-next').textContent, 'Current task outcome');
  assert.equal(ui.get('work-intent-more-label').textContent, 'Read the full text');
  assert.equal(ui.get('work-intent-more').hidden, true);
  ui.render(undefined);
  assert.equal(ui.get('work-intent').hidden, true);
  assert.equal(ui.get('work-intent-next').textContent, '');
  assert.equal(ui.get('work-intent-full').textContent, '');
});
