import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { bytesHash, digest } from '../dist/identity.js';
import { reviewSession } from '../dist/revisit/session.js';
import { agree } from '../dist/schema.js';
import { candidateId } from '../dist/verify.js';
import { content, goal } from './helpers.mjs';

const browser = process.env.CLINX_BROWSER_EXECUTABLE;
const live = { skip: browser ? false : 'Set CLINX_BROWSER_EXECUTABLE for Chromium' };
const report = { type: 'report', before: '查看名单', after: '选择的对象有误' };
const record = { type: 'record', outcome: 'pass', actual: '看到所选对象' };
const firstControl = { kind: 'button', name: '选择' };

// Use a real Chromium scene but control the interval between the team's
// successful commit and the next read, without a timing race on the database.
async function open(t, { subject = 'web', body = '<button>选择</button>', interruption } = {}) {
  const bytes = Buffer.from('<!doctype html><meta charset="utf-8">' + body);
  const artifact = bytesHash(bytes);
  const delivery = content();
  delivery.components[0].artifact = artifact;
  const candidate = candidateId(delivery);
  const active = { actor: 'qa', project: 'p', roles: ['reviewer'], epoch: 1 };
  const now = Date.now();
  const work = {
    project: 'p',
    work: 'w',
    createdBy: 'maker',
    rev: 1,
    seq: 2,
    window: 1,
    assigned: 'qa',
    assignment: 1,
    candidate,
    author: 'maker',
    archived: false,
    pending: null,
    updatedAt: now,
    windowOpened: now,
    goal: {
      ...goal,
      executor: 'maker',
      reviewer: 'qa',
      independent: true,
      checks: [
        {
          ...goal.checks[0],
          method: 'review',
          subject,
          when: subject === 'device' ? '真机断网后重新连接' : '选择当前对象',
          expect: '只处理所选对象',
        },
      ],
      combinations: [
        {
          ...goal.combinations[0],
          consumer: subject === 'device' ? 'physical phone' : 'browser',
          checks: ['page'],
        },
      ],
    },
  };
  work.agreement = agree(work.project, work.work, work.rev, 1, work.goal);
  const info = {
    project: 'p',
    work: 'w',
    rev: 1,
    seq: 2,
    candidate,
    publisher: 'maker',
    component: 'app',
    artifact,
    format: 'html',
    size: bytes.length,
    expiresAt: now + 600000,
    recipient: 'qa',
    status: 'available',
  };
  const writes = [];
  let unavailable = false;
  const api = {
    me: async () => active,
    artifact: async () => ({ info, content: bytes.toString('base64') }),
    async result() {
      if (unavailable) {
        unavailable = false;
        throw Error('Read failed after acknowledged write');
      }
      return {
        work: { ...work },
        scope: work.agreement.scope,
        content: delivery,
        artifacts: [info],
        issues: [],
        complete: true,
        evidence: digest(work),
        mayReview: true,
      };
    },
    async apply(command, manual) {
      assert.equal(command.expected, work.seq);
      assert.equal(!!manual, command.type === 'record');
      writes.push(command);
      const receipt = {
        type: command.type,
        work: 'w',
        requestId: command.requestId,
        actor: active.actor,
        epoch: 1,
        rev: 1,
        seq: ++work.seq,
        window: 1,
        candidate,
        at: Date.now(),
      };
      if (interruption === 'later edit') work.seq++;
      if (interruption === 'read failure') unavailable = true;
      return receipt;
    },
  };
  const session = await reviewSession(api, {
    browser,
    work: 'w',
    event: 2,
    check: 'page',
    combination: 'local',
  });
  t.after(() => session.close());
  const initial = await session.request();
  const started = await session.request({ type: 'start', version: initial.version });
  assert.deepEqual(started.view.controls, [firstControl]);
  const choose = () => session.request({ type: 'click', index: 0, version: started.version });
  return { writes, session, started, choose };
}

for (const subject of ['device', 'data', 'api', 'runtime', 'source', 'regression']) {
  test(
    'an offline HTML preview can report a problem but cannot certify ' + subject,
    live,
    async (t) => {
      const { writes, session, choose } = await open(t, { subject });
      const state = await choose();
      assert.equal(state.canRecord, false);
      assert.equal(state.canReport, true);
      await assert.rejects(session.request({ ...record, version: state.version }), {
        code: 'REVISIT_ACTION',
      });
      assert.equal(writes.length, 0);
      const next = await session.request();
      const submitted = await session.request({ ...report, version: next.version });
      assert(submitted.done);
      assert.deepEqual(
        writes.map((c) => c.type),
        ['feedback'],
      );
    },
  );
}

test(
  'a changing row invalidates a click even when the unique control name stays the same',
  live,
  async (t) => {
    const { session, started, choose, writes } = await open(t, {
      body: `
    <div id="row">第 0 项</div><button id="pick">选择</button>
    <script>
      const row = document.querySelector('#row');
      const pick = document.querySelector('#pick');
      let n=0;
      setInterval(()=>{row.textContent='第 '+(++n)+' 项'},20);
      pick.onclick=()=>{pick.textContent='已选择第 '+n+' 项'};
    </script>`,
    });
    await wait(160);
    await assert.rejects(choose(), { code: 'SCENE_CHANGED' });
    const reread = await session.request();
    assert(reread.version > started.version);
    assert.deepEqual(reread.steps, []);
    assert.equal(reread.canRecord, false);
    assert.equal(reread.canReport, false);
    assert.deepEqual(reread.view.controls, [firstControl]);
    assert(reread.view.image !== started.view.image);
    assert.equal(writes.length, 0);
  },
);

for (const action of [
  report,
  record,
  { ...record, outcome: 'unknown' },
  { ...record, outcome: 'fail' },
]) {
  test(
    'only confirmed ' +
      action.type +
      ' details survive scene disposal: ' +
      (action.outcome ?? 'issue'),
    live,
    async (t) => {
      const { session, choose, writes } = await open(t);
      const before = await choose();
      assert.deepEqual(before.receipts, []);
      const sent = await session.request({ ...action, version: before.version });
      assert(sent.done);
      assert.deepEqual(sent.receipts, [{ ...action, event: 3 }]);
      assert.deepEqual(sent.steps, before.steps);
      assert.equal(sent.view, null);
      assert.equal(sent.canInteract, false);
      assert.equal(sent.canClose, false);
      assert.equal(sent.next, null);
      sent.receipts[0].event = 10;
      sent.steps.length = 0;
      const again = await session.request();
      assert.deepEqual(again.receipts, [{ ...action, event: 3 }]);
      assert.deepEqual(again.steps, before.steps);
      await assert.rejects(session.request({ ...action, version: again.version }), {
        code: 'REVISIT_ACTION',
      });
      assert.equal(writes.length, 1);
    },
  );
}

for (const input of [report, record]) {
  for (const interruption of ['read failure', 'later edit']) {
    test(
      'acknowledged ' + input.type + ' retains its operation ID after ' + interruption,
      live,
      async (t) => {
        const { session, choose, writes } = await open(t, { subject: 'experience', interruption });
        const state = await choose();
        assert.equal(state.canRecord, true);
        const submit = () => session.request({ ...input, version: state.version });
        const committed = (err) => {
          assert.equal(writes.length, 1);
          assert.equal(err.code, 'REVISIT_COMMITTED');
          assert.equal(err.status, 410);
          assert(err.message.includes(writes[0].requestId));
          assert.equal(err.view, undefined);
          assert(!JSON.stringify(err).includes('iVBORw0KGgo'));
          return true;
        };
        await assert.rejects(submit(), committed);
        await assert.rejects(session.request(), committed);
        await assert.rejects(submit(), committed);
        assert.deepEqual(
          writes.map((c) => c.type),
          [input.type === 'record' ? 'record' : 'feedback'],
        );
      },
    );
  }
}
