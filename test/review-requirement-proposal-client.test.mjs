import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  requirementProposalHtml,
  requirementProposalScript,
} from '../dist/review-requirement-proposal-ui.js';

const operation = '11111111-1111-4111-8111-111111111111';
const otherOperation = '22222222-2222-4222-8222-222222222222';
const submission = '2026-01-01T00-00-00-000Z-33333333-3333-4333-8333-333333333333';
const sha = (value) => value.repeat(64);
const base = '/tasks/change';
const storageKey = 'clinx-requirement-adoption:' + base + ':fixture';
const tick = () => new Promise(setImmediate);
const copy = (value) => JSON.parse(JSON.stringify(value));
const task = {
  id: 'change',
  title: 'Saved requirement',
  outcome: 'Preserve the existing result',
  scope: ['Existing scope'],
  invariants: ['Keep original records'],
  nonGoals: ['No deployment'],
  claims: ['product'],
  defaultClaim: 'product',
  obligations: [],
};
function report(extra = {}) {
  return {
    taskId: task.id,
    operation,
    proposal: {
      kind: 'clinx-requirement-proposal',
      taskId: task.id,
      summary: 'Original <interpretation> preserved literally.',
      agreement: {
        title: 'Understood requirement',
        outcome: 'Keep unfinished user work',
        scope: ['Retain pending changes'],
        invariants: ['Preserve the original input'],
        nonGoals: ['No deployment'],
      },
      verification: { claims: ['product'], defaultClaim: 'product', obligations: [] },
      questions: [],
    },
    origin: { operation },
    proposalDigest: sha('a'),
    configDigest: sha('b'),
    contractDigest: sha('c'),
    current: 'current',
    citations: [],
    rawReply: '<original complete reply>',
    issue: null,
    issues: [],
    ...extra,
  };
}
function proposed(extra = {}) {
  const data = report();
  return {
    taskId: task.id,
    proposalDigest: data.proposalDigest,
    configDigest: data.configDigest,
    contractDigest: data.contractDigest,
    previewDigest: sha('d'),
    requestDigest: sha('e'),
    submission,
    candidate: { ...copy(task), ...data.proposal.agreement },
    saveInput: {
      source: { operation },
      submission,
      expectedProposalDigest: data.proposalDigest,
      expectedPreviewDigest: sha('d'),
    },
    ...extra,
  };
}
function pendingValue() {
  const value = proposed();
  return {
    version: 1,
    taskId: task.id,
    operation,
    pending: {
      kind: 'adoption',
      submission,
      requestDigest: value.requestDigest,
      input: value.saveInput,
    },
  };
}
function recovery(state, extra = {}) {
  return {
    taskId: task.id,
    submission,
    requestDigest: sha('e'),
    state,
    saved: state === 'saved',
    issue: null,
    ...extra,
  };
}
function savedReference() {
  return { revision: submission, digest: sha('f') };
}
function savedRecovery(extra = {}) {
  return recovery('saved', {
    reference: savedReference(),
    contractDigest: sha('9'),
    adoption: {
      taskId: task.id,
      submission,
      source: { operation },
      proposalDigest: sha('a'),
      requestDigest: sha('e'),
    },
    ...extra,
  });
}
function preparedInvestigation() {
  return {
    taskId: task.id,
    selection: { id: otherOperation, digest: sha('4') },
    request: { requirement: { operation }, expectedProposalDigest: sha('a') },
  };
}
function client({ storage = new Map(), selectors = 'proposalOperation=' + operation } = {}) {
  const nodes = new Map(),
    requests = [],
    navigations = [],
    locks = [];
  const state = {
    dirty: false,
    writesFail: false,
    removesFail: false,
    navigationError: null,
    saved: 0,
    agreement: {
      task: copy(task),
      workspace: { configDigest: sha('b') },
      contractDigest: sha('c'),
      allowTaskWrites: true,
    },
  };
  class Element {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.children = [];
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.classList = { toggle() {} };
    }
    append(...children) {
      this.children.push(...children);
    }
    replaceChildren(...children) {
      this.children = children;
      this._text = '';
    }
    set textContent(value) {
      this._text = String(value);
      this.children = [];
    }
    get textContent() {
      return this._text + this.children.map((child) => child.textContent).join('');
    }
    set innerHTML(_) {
      throw Error('Requirement output must remain literal text');
    }
    removeAttribute(name) {
      delete this[name];
    }
    querySelectorAll(selector) {
      return this.children.flatMap((child) => [
        ...(child.tagName === selector.toUpperCase() ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    }
  }
  for (const match of requirementProposalHtml('en').matchAll(
    /<([a-z][a-z0-9-]*)\b[^>]*\bid="([^"]+)"[^>]*>/gi,
  )) {
    const el = new Element(match[1]);
    el.hidden = /\bhidden(?:\s|>|=)/.test(match[0]);
    nodes.set(match[2], el);
  }
  const get = (id) => nodes.get('rp-' + id);
  const context = vm.createContext({
    document: {
      documentElement: { lang: 'en' },
      getElementById: (id) => nodes.get(id),
      createElement: (tag) => new Element(tag),
    },
    URLSearchParams,
    crypto: { randomUUID: () => otherOperation },
    location: {
      pathname: base + '/agreement',
      assign(url) {
        navigations.push(url);
        if (state.navigationError) throw state.navigationError;
      },
    },
    history: { replaceState() {} },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem(key, value) {
        if (state.writesFail) throw Error('storage full');
        storage.set(key, value);
      },
      removeItem(key) {
        if (state.removesFail) throw Error('storage unavailable');
        storage.delete(key);
      },
    },
    options: {
      base,
      token: 'fixture',
      request: (path, options = {}) =>
        new Promise((resolve, reject) => requests.push({ path, options, resolve, reject })),
      agreement: () => state.agreement,
      dirty: () => state.dirty,
      afterSave: () => state.saved++,
      onLock: (locked) => locks.push(locked),
      initialSelectors: new URLSearchParams(selectors),
    },
  });
  vm.runInContext(
    requirementProposalScript + '\nglobalThis.ui=createRequirementProposalUI(options);',
    context,
  );
  return {
    get,
    state,
    requests,
    storage,
    navigations,
    locks,
    update: () => context.ui.update(),
    click: (id) => get(id).onclick(),
    async resolve(index, value) {
      assert.ok(requests[index], 'expected request ' + index);
      requests[index].resolve(value);
      await tick();
    },
    async reject(index, error = Error('connection lost')) {
      requests[index].reject(error);
      await tick();
    },
  };
}
async function ready(ui) {
  ui.update();
  await ui.resolve(0, report());
  await ui.resolve(1, proposed());
  assert.equal(ui.get('save').disabled, false);
}

test('exact selected source is read then previewed without copying fields or accepting claims', async () => {
  const ui = client();
  await ready(ui);
  assert.deepEqual(JSON.parse(ui.requests[0].options.body), { operation });
  assert.deepEqual(JSON.parse(ui.requests[1].options.body), { source: { operation } });
  assert.equal(ui.get('title').textContent, 'Understood requirement');
  assert.equal(ui.get('raw').textContent, '<original complete reply>');
  assert.match(ui.get('verification').textContent, /product/);
  assert.match(ui.get('changes').textContent, /Saved requirement.*Understood requirement/s);
  assert.equal(ui.storage.size, 0);
  assert.equal(ui.state.saved, 0);
});

test('cross-operation read and mismatched preview cannot enable adoption', async (t) => {
  await t.test('read identity', async () => {
    const ui = client();
    ui.update();
    await ui.resolve(0, report({ origin: { operation: otherOperation } }));
    assert.equal(ui.requests.length, 1);
    assert.equal(ui.get('content').hidden, true);
    assert.equal(ui.get('save').disabled, true);
  });
  await t.test('preview source digest', async () => {
    const ui = client();
    ui.update();
    await ui.resolve(0, report());
    await ui.resolve(1, proposed({ proposalDigest: sha('f') }));
    assert.equal(ui.get('content').hidden, false);
    assert.equal(ui.get('save').disabled, true);
    await ui.click('save');
    assert.equal(ui.requests.length, 2);
  });
});

test('noncurrent proposals retain their original text when current digests are unavailable', async (t) => {
  for (const current of ['changed', 'unavailable']) {
    await t.test(current, async () => {
      const ui = client();
      ui.update();
      await ui.resolve(
        0,
        report({
          current,
          configDigest: null,
          contractDigest: null,
          issue: 'Current input unavailable',
        }),
      );
      assert.equal(ui.get('content').hidden, false);
      assert.equal(ui.get('raw').textContent, '<original complete reply>');
      assert.equal(ui.get('title').textContent, 'Understood requirement');
      assert.match(ui.get('basis').textContent, /historical proposal/);
      assert.match(ui.get('error').textContent, /Current input unavailable/);
      assert.equal(ui.get('save').disabled, true);
      assert.equal(ui.get('investigate').disabled, true);
      assert.equal(ui.requests.length, 1);
    });
  }
});

test('unsaved edits block both adoption and investigation navigation without erasing edits', async () => {
  const ui = client();
  await ready(ui);
  ui.state.dirty = true;
  ui.update();
  assert.equal(ui.get('save').disabled, true);
  await ui.click('save');
  assert.equal(ui.requests.length, 2);
  void ui.click('retry');
  const data = report();
  data.proposal.questions = ['Which existing contract is authoritative?'];
  await ui.resolve(2, data);
  assert.equal(ui.get('investigate').disabled, true);
  await ui.click('investigate');
  assert.equal(ui.requests.length, 3);
  assert.equal(ui.state.dirty, true);
  assert.deepEqual(ui.navigations, []);
});

test('parent agreement changes during preview or before action leave the old proposal read-only', async () => {
  const ui = client();
  ui.update();
  await ui.resolve(0, report());
  ui.state.agreement.contractDigest = sha('f');
  await ui.resolve(1, proposed());
  assert.equal(ui.get('save').disabled, true);
  assert.match(ui.get('basis').textContent, /historical/);
  ui.state.agreement.contractDigest = sha('c');
  void ui.click('retry');
  await ui.resolve(2, report());
  await ui.resolve(3, proposed());
  assert.equal(ui.get('save').disabled, false);
  ui.state.agreement.contractDigest = sha('f');
  ui.update();
  await ui.click('save');
  assert.equal(ui.requests.length, 4);
});

test('an unconfirmed save keeps its exact identity and recovery only reads that submission', async () => {
  const ui = client();
  await ready(ui);
  void ui.click('save');
  assert.deepEqual(JSON.parse(ui.storage.get(storageKey)), pendingValue());
  assert.deepEqual(JSON.parse(ui.requests[2].options.body), proposed().saveInput);
  assert.equal(ui.locks.at(-1), true);
  await ui.reject(2);
  assert.equal(ui.get('recover').hidden, false);
  assert.equal(ui.get('save').disabled, true);
  await ui.click('save');
  void ui.click('recover');
  assert.equal(ui.requests[3].path, '/api/agreement/proposals/submissions/' + submission);
  assert.equal(ui.requests[3].options.method, undefined);
  await ui.resolve(3, recovery('unknown', { issue: 'Replacement remains unconfirmed' }));
  assert.deepEqual(JSON.parse(ui.storage.get(storageKey)), pendingValue());
  void ui.click('recover');
  await ui.resolve(4, recovery('saved'));
  assert.equal(ui.requests.filter((entry) => entry.path.endsWith('/save')).length, 1);
  assert.equal(ui.storage.size, 0);
  assert.equal(ui.state.saved, 1);
  assert.equal(ui.locks.at(-1), false);
  assert.equal(ui.get('next').href, base + '/work#delivery=prepare&focus=build');
});

test('changed submission has an explicit exit that preserves server history and sends no second save', async () => {
  const ui = client({ storage: new Map([[storageKey, JSON.stringify(pendingValue())]]) });
  ui.update();
  assert.equal(ui.requests[0].path, '/api/agreement/proposals/submissions/' + submission);
  await ui.resolve(0, recovery('changed', { issue: 'Requirement was edited afterward' }));
  assert.equal(ui.get('leave-changed').hidden, false);
  assert.equal(ui.locks.at(-1), true);
  await ui.click('leave-changed');
  assert.equal(ui.storage.size, 0);
  assert.deepEqual(ui.navigations, [base + '/agreement']);
  assert.equal(ui.requests.length, 1);
});

test('storage failure before submission blocks the write and locks parent edits', async () => {
  const ui = client();
  await ready(ui);
  ui.state.writesFail = true;
  await ui.click('save');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.get('save').disabled, true);
  assert.equal(ui.locks.at(-1), true);
  assert.equal(ui.get('raw').textContent, '<original complete reply>');
});

test('failed recovery cleanup retains the original submission without replay', async () => {
  const ui = client({ storage: new Map([[storageKey, JSON.stringify(pendingValue())]]) });
  ui.state.removesFail = true;
  ui.update();
  await ui.resolve(0, recovery('saved'));
  assert.deepEqual(JSON.parse(ui.storage.get(storageKey)), pendingValue());
  assert.equal(ui.state.saved, 0);
  assert.equal(ui.locks.at(-1), true);
  assert.equal(ui.get('recover').disabled, true);
  await ui.click('recover');
  assert.equal(ui.requests.length, 1);
});

test('failed reread retains historical questions but cannot reuse their old current state', async () => {
  const ui = client();
  const data = report();
  data.proposal.questions = ['Investigate the original boundary'];
  ui.update();
  await ui.resolve(0, data);
  assert.equal(ui.get('investigate').disabled, false);
  void ui.click('retry');
  await ui.reject(1);
  assert.match(ui.get('questions').textContent, /Investigate the original boundary/);
  assert.equal(ui.get('raw').textContent, '<original complete reply>');
  assert.equal(ui.get('investigate').disabled, true);
  await ui.click('investigate');
  assert.equal(ui.requests.length, 2);
});

test('another proposal link cannot replace an existing unconfirmed identity in this tab', async () => {
  const ui = client({
    storage: new Map([[storageKey, JSON.stringify(pendingValue())]]),
    selectors: 'proposalOperation=' + otherOperation,
  });
  ui.update();
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.get('resume-original').hidden, false);
  assert.equal(ui.get('resume-original').href, base + '/agreement#proposalOperation=' + operation);
  assert.deepEqual(JSON.parse(ui.storage.get(storageKey)), pendingValue());
  assert.equal(ui.locks.at(-1), true);
});

test('refresh restores the exact current adoption by its contract pointer without rewriting or promoting old citations', async () => {
  const ui = client();
  ui.state.agreement.task.requirementAdoption = savedReference();
  ui.state.agreement.contractDigest = sha('9');
  ui.state.writesFail = true;
  ui.state.removesFail = true;
  ui.update();
  await ui.resolve(
    0,
    report({
      current: 'changed',
      contractDigest: sha('9'),
      citations: [
        {
          citation: { kind: 'intake' },
          state: 'changed',
          issue: 'The declaration has since been adopted',
        },
      ],
    }),
  );
  assert.equal(ui.requests[1].path, '/api/agreement/proposals/submissions/' + submission);
  assert.equal(ui.requests[1].options.method, undefined);
  await ui.resolve(1, savedRecovery());
  assert.equal(ui.get('save').hidden, true);
  assert.equal(ui.get('generate').hidden, true);
  assert.equal(ui.get('next').hidden, false);
  assert.equal(ui.get('next').href, base + '/work#delivery=prepare&focus=build');
  assert.match(ui.get('basis').textContent, /retained source of the saved understanding/);
  assert.match(ui.get('sources').textContent, /changed/);
  assert.equal(ui.get('raw').textContent, '<original complete reply>');
  assert.equal(ui.state.saved, 0, 'read restoration must not invoke the after-save callback');
  assert.equal(ui.storage.size, 0);
  assert.equal(ui.requests.length, 2);
});

test('saved refresh refuses mismatched recovery bindings and preserves historical output', async (t) => {
  const mismatches = [
    ['task', { taskId: 'other' }],
    ['submission', { submission: 'other' }],
    ['reference', { reference: { ...savedReference(), digest: sha('1') } }],
    ['contract', { contractDigest: sha('2') }],
    ['proposal', { adoption: { ...savedRecovery().adoption, proposalDigest: sha('3') } }],
    ['unknown', { state: 'unknown', saved: false }],
  ];
  for (const [name, mismatch] of mismatches) {
    await t.test(name, async () => {
      const ui = client();
      ui.state.agreement.task.requirementAdoption = savedReference();
      ui.state.agreement.contractDigest = sha('9');
      ui.update();
      await ui.resolve(0, report({ current: 'changed', contractDigest: sha('9') }));
      await ui.resolve(1, savedRecovery(mismatch));
      assert.equal(ui.get('next').hidden, true);
      assert.equal(ui.get('save').disabled, true);
      assert.equal(ui.get('raw').textContent, '<original complete reply>');
      assert.match(ui.get('basis').textContent, /historical/);
      assert.equal(ui.requests.length, 2);
      assert.equal(ui.state.saved, 0);
    });
  }
});

test('a parent contract change during saved restoration cannot confirm the previous snapshot', async () => {
  const ui = client();
  ui.state.agreement.task.requirementAdoption = savedReference();
  ui.state.agreement.contractDigest = sha('9');
  ui.update();
  await ui.resolve(0, report({ current: 'changed', contractDigest: sha('9') }));
  ui.state.agreement.contractDigest = sha('2');
  await ui.resolve(1, savedRecovery());
  assert.equal(ui.get('next').hidden, true);
  assert.equal(ui.get('save').disabled, true);
  assert.equal(ui.requests.length, 2);
});

test('the current adoption from another operation is not attributed to the selected proposal', async () => {
  const ui = client();
  ui.state.agreement.task.requirementAdoption = savedReference();
  ui.state.agreement.contractDigest = sha('9');
  ui.update();
  await ui.resolve(0, report({ contractDigest: sha('9') }));
  await ui.resolve(
    1,
    savedRecovery({
      adoption: { ...savedRecovery().adoption, source: { operation: otherOperation } },
    }),
  );
  assert.equal(ui.requests[2].path, '/api/agreement/proposals/preview');
  assert.equal(ui.get('next').hidden, true);
  await ui.resolve(2, proposed({ contractDigest: sha('9') }));
  assert.equal(ui.get('save').disabled, false);
  assert.equal(ui.get('save').hidden, false);
  assert.equal(ui.state.saved, 0);
});

async function investigationReady(ui) {
  const data = report();
  data.proposal.questions = ['Investigate the original boundary'];
  ui.update();
  await ui.resolve(0, data);
  void ui.click('investigate');
  await ui.resolve(1, preparedInvestigation());
}

test('prepared investigation retains one exact continuation and prevents another preparation', async () => {
  const ui = client();
  await investigationReady(ui);
  assert.equal(ui.get('next').hidden, false);
  const next = new URLSearchParams(ui.get('next').href.split('#')[1]);
  assert.equal(next.get('purpose'), 'investigate');
  assert.deepEqual(JSON.parse(next.get('investigation')), preparedInvestigation().selection);
  assert.equal(ui.get('investigate').hidden, true);
  assert.equal(ui.get('investigate').disabled, true);
  ui.update();
  await ui.click('investigate');
  assert.equal(ui.requests.length, 2);
  assert.equal(
    ui.requests.filter((entry) => entry.path === '/api/investigations/inputs').length,
    1,
  );
  assert.equal(ui.navigations.length, 1);
  assert.equal(ui.storage.size, 0);
});

test('a rejected navigation retains the prepared investigation and cannot create another input', async () => {
  const ui = client();
  ui.state.navigationError = Error('Navigation was blocked');
  await investigationReady(ui);
  assert.match(ui.get('status').textContent, /investigation is prepared/);
  assert.match(ui.get('error').textContent, /Navigation was blocked/);
  assert.equal(ui.get('next').hidden, false);
  assert.equal(ui.get('recover').hidden, true);
  assert.equal(ui.get('investigate').hidden, true);
  await ui.click('investigate');
  assert.equal(ui.requests.length, 2);
  assert.equal(ui.navigations.length, 1, 'the navigation itself is not automatically retried');
});

test('rereading a prepared proposal clears its old next link before the read finishes', async () => {
  const ui = client();
  await investigationReady(ui);
  void ui.click('retry');
  assert.equal(ui.get('next').hidden, true);
  assert.equal(ui.get('next').href, undefined);
  await ui.reject(2);
  assert.equal(ui.get('next').hidden, true);
  assert.equal(ui.get('next').href, undefined);
  assert.equal(ui.get('investigate').disabled, true);
});

test('selecting another proposal clears both adopted and investigation continuation links', async (t) => {
  for (const previous of ['adopted', 'investigation']) {
    await t.test(previous, async () => {
      const ui = client();
      if (previous === 'investigation') {
        await investigationReady(ui);
      } else {
        ui.state.agreement.task.requirementAdoption = savedReference();
        ui.state.agreement.contractDigest = sha('9');
        ui.update();
        await ui.resolve(0, report({ current: 'changed', contractDigest: sha('9') }));
        await ui.resolve(1, savedRecovery());
      }
      assert.equal(ui.get('next').hidden, false);
      void ui.click('history');
      await ui.resolve(2, {
        taskId: task.id,
        candidates: [{ operation: otherOperation, createdAt: '2026-01-01', state: 'completed' }],
      });
      ui.get('candidates').querySelectorAll('button')[0].onclick();
      assert.equal(ui.get('next').hidden, true);
      assert.equal(ui.get('next').href, undefined);
      assert.deepEqual(JSON.parse(ui.requests[3].options.body), { operation: otherOperation });
      await ui.reject(3);
      assert.equal(ui.get('next').hidden, true);
      assert.equal(ui.get('next').href, undefined);
    });
  }
});

test('recovering a prepared investigation only reads the old input and keeps its exact link', async () => {
  const retained = {
    version: 1,
    taskId: task.id,
    operation,
    pending: {
      kind: 'investigation',
      id: otherOperation,
      body: {
        id: otherOperation,
        requirement: { operation },
        expectedProposalDigest: sha('a'),
      },
    },
  };
  const ui = client({ storage: new Map([[storageKey, JSON.stringify(retained)]]) });
  ui.update();
  assert.equal(ui.requests[0].path, '/api/investigations/inputs/' + otherOperation);
  assert.equal(ui.requests[0].options.method, undefined);
  await ui.resolve(0, preparedInvestigation());
  assert.equal(ui.get('next').hidden, false);
  assert.equal(ui.get('investigate').hidden, true);
  assert.equal(ui.get('investigate').disabled, true);
  await ui.click('investigate');
  assert.equal(ui.requests.length, 1);
});
