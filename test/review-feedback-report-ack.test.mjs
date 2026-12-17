import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { reviewHtml } from '../dist/review-ui.js';
import { feedbackReportAcknowledgement } from '../dist/review-feedback-update-state.js';

// Execute the shipped submission function with controlled form and transport
// boundaries. This checks response handling, not browser layout or live HTTP.
const script = reviewHtml('zh-CN').match(/<script>([\s\S]*)<\/script>/)[1];
const taskIdentity = script.slice(
  script.indexOf('function currentTaskId()'),
  script.indexOf('async function readTaskIdentity()'),
);
const submission = script.slice(
  script.indexOf('async function submitReport(event)'),
  script.indexOf('async function submitUpdate(event)'),
);

function client() {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id))
      elements.set(id, {
        value: '',
        textContent: '',
        checked: false,
        resetCount: 0,
        reset() {
          this.resetCount++;
        },
      });
    return elements.get(id);
  };
  for (const [id, value] of Object.entries({
    'report-title': 'The request fails',
    reporter: 'Reviewer',
    target: 'Preview',
    revision: 'candidate-1',
    expected: 'The request succeeds',
    actual: 'An error is shown',
    steps: 'Open the preview\nSubmit the form',
  }))
    get(id).value = value;
  const requests = [];
  const counters = { identity: 0, persisted: 0, forgotten: 0, refreshed: 0 };
  const context = vm.createContext({
    $: get,
    reportWriting: false,
    reportAccessDisabled: false,
    pendingReport: undefined,
    reportBasis: { digest: 'a'.repeat(64) },
    reportReferences: [],
    inspectionRequest: 0,
    current: { task: { id: 'change' } },
    crypto: {
      randomUUID() {
        counters.identity++;
        return '11111111-1111-4111-8111-111111111111';
      },
    },
    window: {},
    beginReportDraft() {},
    persistReportDraft() {
      counters.persisted++;
      return true;
    },
    setReportWriting(value) {
      context.reportWriting = value;
    },
    api(path, options) {
      return new Promise((resolve) => requests.push({ path, options, resolve }));
    },
    say: (_en, zh) => zh,
    message(text) {
      get('message').textContent = text;
    },
    forgetReportDraft() {
      counters.forgotten++;
    },
    renderReportDraft() {},
    recoveryIdentity() {},
    showPanel() {},
    async refresh() {
      counters.refreshed++;
      throw new Error('Read temporarily unavailable');
    },
    appendSavedScenarioReturn() {},
  });
  vm.runInContext(
    `const pageTaskId=null;let authenticatedTaskId=null;\n${taskIdentity}\nconst feedbackReportAcknowledgement=${feedbackReportAcknowledgement.toString()};\n${submission}`,
    context,
  );
  return {
    requests,
    counters,
    get,
    run: (source) => vm.runInContext(source, context),
    submit: () => vm.runInContext('submitReport({preventDefault(){}})', context),
  };
}

function acknowledgement(request) {
  const input = JSON.parse(request.options.body);
  return {
    taskId: 'change',
    id: input.id,
    sequence: 1,
    alreadyRecorded: false,
    path: `.clinx/feedback/change/${input.id}/00000001.json`,
    record: {
      taskId: 'change',
      id: input.id,
      sequence: 1,
      previousDigest: null,
      event: { kind: 'report', report: input },
    },
  };
}

test('unknown successful report responses retain the exact draft and ID without replay or refresh', async () => {
  for (const change of [
    () => ({}),
    (ack) => ({ ...ack, taskId: 'other-task' }),
    (ack) => ({ ...ack, id: 'other-report' }),
    (ack) => ({ ...ack, record: undefined }),
    (ack) => ({
      ...ack,
      record: {
        ...ack.record,
        event: { ...ack.record.event, report: { ...ack.record.event.report, actual: 'Other' } },
      },
    }),
  ]) {
    const c = client();
    const saving = c.submit();
    const request = c.requests[0];
    const original = JSON.parse(request.options.body);
    request.resolve(change(acknowledgement(request)));
    await saving;
    assert.deepEqual(JSON.parse(c.run('JSON.stringify(pendingReport)')), original);
    assert.equal(c.get('actual').value, original.actual);
    assert.equal(c.get('report-form').resetCount, 0);
    assert.equal(c.counters.forgotten, 0);
    assert.equal(c.counters.refreshed, 0);
    assert.equal(c.requests.length, 1);
    assert.equal(c.counters.identity, 1);
    assert.equal(c.run('reportWriting'), false);
    assert.match(c.get('message').textContent, /已保留草稿和提交编号/);
    assert.match(c.get('message').textContent, /未自动重发/);
  }
});

test('confirmed fresh and idempotent report responses clear the draft even if the following read fails', async () => {
  for (const alreadyRecorded of [false, true]) {
    const c = client();
    const saving = c.submit();
    const request = c.requests[0];
    const ack = acknowledgement(request);
    if (alreadyRecorded) {
      ack.alreadyRecorded = true;
      ack.sequence = 2;
      delete ack.record;
    }
    request.resolve(ack);
    await saving;
    assert.equal(c.run('pendingReport'), null);
    assert.equal(c.get('report-form').resetCount, 1);
    assert.equal(c.counters.forgotten, 1);
    assert.equal(c.counters.refreshed, 1);
    assert.equal(c.requests.length, 1);
    assert.equal(c.run('reportWriting'), false);
    assert.match(c.get('message').textContent, /报告已保存/);
    assert.match(c.get('message').textContent, /刷新失败/);
  }
});

test('report acknowledgement flow retains the draft without dispatch when its task identity is unavailable', async () => {
  const c = client();
  c.run('current={};');
  await c.submit();
  assert.equal(c.requests.length, 0);
  assert.equal(c.counters.identity, 0);
  assert.equal(c.get('report-form').resetCount, 0);
  assert.equal(c.counters.forgotten, 0);
  assert.equal(c.get('actual').value, 'An error is shown');
  assert.match(c.get('message').textContent, /任务身份暂时无法核对/);
});
