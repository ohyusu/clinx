import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { inquiryFixture, waitFor, barrier, call } from './requirement-inquiry-fixture.mjs';
import { json, put } from './helpers.mjs';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { inspectInvestigationRead } from '../dist/investigation-reader.js';

const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));
const operationPath = (s, id) => join(s.root, '.clinx/browser-host-operations/change', id);
const inquiryPath = (s, id) => join(s.root, '.clinx/requirement-inquiries/change', id);

async function begin(t, options = {}) {
  const s = await inquiryFixture(t, options),
    owner = await s.openOwner();
  const { input, preview } = await s.prepare(owner);
  await owner.inquiries.start('change', input);
  return { s, owner, input, preview };
}

// These are actual local protocol and file-reader integrations. Synthetic final
// messages cannot demonstrate model quality, user efficiency or real delivery.
test(
  'one explicit inquiry adopts its exact preview and automatically reaches a completed child report',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t),
      owner = await s.openOwner();
    const contractPath = join(s.root, 'clinx/tasks/change/contract.json');
    const before = await readFile(contractPath),
      source = await readFile(join(s.root, 'src/version.json'));
    const { input } = await s.prepare(owner),
      resumes = s.state.resumes;
    assert.equal(s.state.starts, 0, 'preparing is not starting');
    await owner.inquiries.start('change', input);
    const view = await s.terminal(owner, input.id);
    assert.equal(view.state, 'completed', JSON.stringify(view));
    assert.equal(
      s.state.requests[0].resumes,
      resumes + 1,
      'adoption preserves the preview and performs only the required start-time policy recheck',
    );
    assert.deepEqual(s.state.requests[0].request.input, input.expectedPreview);
    assert.deepEqual(
      s.state.requests.map((item) => item.stage),
      ['requirement', 'investigate', 'plan', 'analysis', 'plan'],
    );
    assert.equal(view.budget.nativeTurnsUsed, 5);
    assert.equal(view.budget.nativeTurnsLimit, 6);
    assert.ok(view.delegation);
    const report = await readInvestigationArchive(s.root, 'change', view.latestReport.operation);
    assert.equal(report.report.findings[0].classification, 'fact');
    assert.deepEqual(report.report.findings[1], s.business);
    const readDir = join(
      s.root,
      '.clinx/investigation-delegations/change',
      view.delegation.id,
      'reads',
    );
    const reads = await readdir(readDir);
    assert.equal(reads.length, 1);
    const captured = await inspectInvestigationRead(s.root, 'change', view.delegation.id, reads[0]);
    assert.equal(captured.state, 'completed');
    assert.equal(captured.content, source.toString('utf8'));
    assert.ok(
      (await readFile(contractPath)).equals(before),
      'business choices and task scope remain unchanged',
    );
    assert.ok((await readFile(join(s.root, 'src/version.json'))).equals(source));
    await assert.rejects(readFile(join(s.root, 'unexpected-execution')), { code: 'ENOENT' });
    const handoff = await parse(join(inquiryPath(s, input.id), 'handoff.json'));
    const child = await parse(
      join(s.root, '.clinx/investigation-delegations/change', view.delegation.id, 'request.json'),
    );
    assert.deepEqual(child.inquiry, handoff);
    assert.equal(child.expiresAt, (await parse(s.requestPath(input.id))).expiresAt);
  },
);

test(
  'read APIs and reloads never create an inquiry, dispatch, resume or adopt returned requirement suggestions',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t, { emptyQuestions: true }),
      review = await s.openReview();
    const before = await readFile(join(s.root, 'clinx/tasks/change/contract.json'));
    for (let count = 0; count < 3; count++) {
      const read = await call(review, '/api/host-turns');
      assert.equal(read.status, 200);
      assert.equal(read.data.requirementInquiry, null);
    }
    assert.equal(s.calls.length, 0);
    const prepared = await call(review, '/api/host-turns/preview', {
      session: s.session,
      locale: 'en',
      purpose: 'requirement',
    });
    assert.equal(prepared.status, 200, JSON.stringify(prepared.data));
    assert.equal(s.state.starts, 0);
    const input = {
      version: 1,
      kind: 'clinx-requirement-inquiry',
      id: randomUUID(),
      expectedPreview: prepared.data.input,
    };
    const started = await call(review, '/api/requirement-inquiries', input);
    assert.equal(started.status, 202, JSON.stringify(started.data));
    const view = await s.terminal(review.owner, input.id);
    assert.equal(view.state, 'completed');
    assert.equal(s.state.starts, 1);
    assert.equal(view.investigation, null);
    assert.equal(view.delegation, null);
    const calls = s.calls.length;
    for (const reader of [review, await s.openReview()]) {
      assert.equal((await call(reader, '/api/host-turns')).status, 200);
      const result = await call(reader, '/api/requirement-inquiries/' + input.id);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assert.equal(result.data.state, 'completed');
    }
    assert.equal(s.calls.length, calls);
    assert.ok((await readFile(join(s.root, 'clinx/tasks/change/contract.json'))).equals(before));
  },
);

test(
  'a complete first investigation retains the unresolved business choice without starting a child',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, { firstReportFact: true });
    const view = await s.terminal(owner, input.id);
    assert.equal(view.state, 'completed', JSON.stringify(view));
    assert.equal(view.budget.nativeTurnsUsed, 2);
    assert.equal(view.delegation, null);
    const report = await readInvestigationArchive(s.root, 'change', view.latestReport.operation);
    assert.deepEqual(report.report.findings[1], s.business);
    const task = await parse(join(s.root, 'clinx/tasks/change/contract.json'));
    assert.equal(task.decisions, undefined);
  },
);

test(
  'a changed reviewed preview or writable native policy cannot be adopted',
  { timeout: 30000 },
  async (t) => {
    for (const writable of [false, true])
      await t.test(
        writable ? 'writable native policy' : 'changed initial instruction',
        async (t) => {
          const s = await inquiryFixture(t, { writable }),
            owner = await s.openOwner();
          const { input } = await s.prepare(owner);
          if (!writable) input.expectedPreview.instruction = 'A different unreviewed instruction';
          const calls = s.calls.length;
          await assert.rejects(owner.inquiries.start('change', input), /preview|read-only|policy/i);
          assert.equal(s.calls.length, calls);
          assert.equal(s.state.starts, 0);
          await assert.rejects(readFile(s.requestPath(input.id)), { code: 'ENOENT' });
        },
      );
  },
);

test(
  'changed source, contract or configuration stops the original inquiry before the next turn',
  { timeout: 30000 },
  async (t) => {
    for (const change of ['source', 'contract', 'configuration'])
      await t.test(change, async (t) => {
        const { s, owner, input } = await begin(t, {
          beforeFinal: async ({ s, stage }) => {
            if (stage !== 'requirement') return;
            if (change === 'source')
              await put(join(s.root, 'src/version.json'), '{"version":"changed"}\n');
            else {
              const path = join(
                s.root,
                change === 'contract' ? 'clinx/tasks/change/contract.json' : 'clinx.config.json',
              );
              const value = await parse(path);
              await json(path, {
                ...value,
                ...(change === 'contract'
                  ? { title: 'Changed scope' }
                  : { name: 'changed fixture' }),
              });
            }
          },
        });
        const view = await s.terminal(owner, input.id);
        assert.equal(view.state, 'unknown', JSON.stringify(view));
        assert.equal(s.state.starts, 1);
        assert.equal(view.delegation, null);
        const calls = s.calls.length;
        assert.equal((await owner.inquiries.start('change', input)).state, 'unknown');
        assert.equal(s.calls.length, calls);
      });
  },
);

test(
  'a native policy change after requirement understanding never starts the prepared investigation',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, {
      beforeFinal: async ({ state, stage }) => {
        if (stage === 'requirement') state.sandbox = { type: 'workspaceWrite' };
      },
    });
    const view = await s.terminal(owner, input.id);
    assert.equal(view.state, 'unknown', JSON.stringify(view));
    assert.equal(s.state.starts, 1);
    assert.match(view.message, /policy|read-only/i);
    assert.equal(view.latestReport, null);
  },
);

test(
  'lost acknowledgements at each real prelude or child stage retain unknown outcomes without replacement turns',
  { timeout: 30000 },
  async (t) => {
    for (const [stage, starts] of [
      ['requirement', 1],
      ['investigate', 2],
      ['analysis', 4],
    ])
      await t.test(stage, async (t) => {
        const { s, owner, input } = await begin(t, { lostStage: stage });
        const view = await s.terminal(owner, input.id);
        assert.equal(view.state, 'unknown', JSON.stringify(view));
        assert.equal(s.state.starts, starts);
        const calls = s.calls.length;
        for (const reader of [owner, await s.openOwner()]) {
          const read = await reader.inquiries.inspect('change', input.id);
          assert.equal(read.state, 'unknown');
          const recovered = await reader.inquiries.start('change', input);
          assert.equal(recovered.state, 'unknown');
          await reader.inquiries.summary('change');
        }
        assert.equal(
          s.calls.length,
          calls,
          'read and same-ID recovery never contact the native host',
        );
        assert.equal(s.state.starts, starts);
      });
  },
);

test(
  'stopping a pending inquiry neither approves nor interrupts the original native turn',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, { pendingStage: 'requirement' });
    await waitFor(
      async () => (await owner.inquiries.inspect('change', input.id)).state === 'waiting',
    );
    const stopped = await owner.inquiries.stopTask('change', input.id);
    assert.equal(stopped.state, 'stopped', JSON.stringify(stopped));
    assert.equal(s.state.starts, 1);
    assert.equal(s.calls.filter((message) => message.method === 'turn/interrupt').length, 0);
    assert.equal(s.calls.filter((message) => message.id === 'inquiry-approval-1').length, 0);
    assert.equal(stopped.latestReport, null);
    const fresh = await s.openOwner(),
      calls = s.calls.length;
    assert.equal((await fresh.inquiries.inspect('change', input.id)).state, 'stopped');
    assert.equal(s.calls.length, calls);
  },
);

test(
  'a new owner reads an active archived inquiry as unknown and cannot resume it',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, { pendingStage: 'requirement' });
    await waitFor(
      async () => (await owner.inquiries.inspect('change', input.id)).state === 'waiting',
    );
    const other = await s.openOwner(),
      calls = s.calls.length;
    const view = await other.inquiries.inspect('change', input.id);
    assert.equal(view.state, 'unknown');
    assert.equal(view.ownerPresent, false);
    assert.equal(view.advancing, false);
    assert.equal((await other.inquiries.start('change', input)).state, 'unknown');
    await other.inquiries.summary('change');
    assert.equal(s.calls.length, calls);
    await owner.turns.stop();
    assert.equal((await s.terminal(owner, input.id)).state, 'unknown');
    assert.equal(s.state.starts, 1);
  },
);

test(
  'stopping during child handoff prevents a late third dispatch without interrupting prior turns',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t),
      owner = await s.openOwner();
    const entered = barrier(),
      held = barrier();
    const transfer = owner.delegations.startFromInquiry;
    owner.delegations.startFromInquiry = async (...args) => {
      entered.release();
      await held.promise;
      return transfer(...args);
    };
    t.after(() => held.release());
    const { input } = await s.prepare(owner);
    await owner.inquiries.start('change', input);
    await entered.promise;
    assert.equal(s.state.starts, 2);
    const stopping = owner.inquiries.stopTask('change', input.id);
    held.release();
    const stopped = await stopping;
    assert.equal(stopped.state, 'stopped', JSON.stringify(stopped));
    assert.equal(s.state.starts, 2);
    assert.equal(s.calls.filter((message) => message.method === 'turn/interrupt').length, 0);
  },
);

test(
  'prelude and two child cycles share six turns and the original fifteen-minute deadline',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, { secondCycle: true });
    const view = await s.terminal(owner, input.id);
    assert.equal(view.state, 'completed', JSON.stringify(view));
    assert.equal(s.state.starts, 6);
    assert.equal(view.budget.nativeTurnsUsed, 6);
    const request = await parse(s.requestPath(input.id));
    assert.equal(Date.parse(request.expiresAt) - Date.parse(request.createdAt), 900000);
    const child = await parse(
      join(s.root, '.clinx/investigation-delegations/change', view.delegation.id, 'request.json'),
    );
    assert.equal(child.expiresAt, request.expiresAt);
    assert.equal(child.inquiry.precedingNativeTurns, 2);
    assert.equal(child.inquiry.maximumNativeTurns, 6);
    const calls = s.calls.length;
    await owner.inquiries.start('change', input);
    await (await s.openOwner()).inquiries.start('change', input);
    assert.equal(s.calls.length, calls);
  },
);

test(
  'expiry during the original turn prevents a new investigation without resetting the budget',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, {
      beforeFinal: async ({ stage }) => {
        if (stage === 'requirement') {
          const advanced = Date.now() + 900001;
          t.mock.method(Date, 'now', () => advanced);
        }
      },
    });
    const view = await s.terminal(owner, input.id);
    t.mock.restoreAll();
    assert.equal(view.state, 'unknown', JSON.stringify(view));
    assert.match(view.message, /time budget|expired/i);
    assert.equal(s.state.starts, 1);
    assert.equal(view.investigation, null);
  },
);

test(
  'a newly created native session keeps its exact first preview and continues after the creation-origin marker disappears',
  { timeout: 30000 },
  async (t) => {
    const s = await inquiryFixture(t, { freshSession: true }),
      owner = await s.openOwner();
    const { input, preview } = await s.prepare(owner);
    assert.equal(s.state.creations, 1);
    assert.equal(s.state.resumes, 0, 'fresh preview uses its retained creation connection');
    assert.equal(preview.native.policyOrigin, 'session-creation');
    await owner.inquiries.start('change', input);
    const view = await s.terminal(owner, input.id);
    assert.equal(view.state, 'completed', JSON.stringify(view));
    assert.equal(s.state.requests[0].resumes, 0);
    assert.equal(s.state.starts, 5);
    assert.ok(view.delegation);
    assert.equal(s.state.creations, 1, 'continuing never creates another native session');
    const fresh = await s.openOwner(),
      calls = s.calls.length;
    assert.equal((await fresh.inquiries.inspect('change', input.id)).state, 'completed');
    assert.equal(s.calls.length, calls);
  },
);

test(
  'same-ID identity changes and archive corruption are rejected without contacting the native host',
  { timeout: 30000 },
  async (t) => {
    for (const damage of ['different-input', 'historical-event', 'missing-native-output'])
      await t.test(damage, async (t) => {
        const { s, owner, input } = await begin(t, { emptyQuestions: true });
        assert.equal((await s.terminal(owner, input.id)).state, 'completed');
        const calls = s.calls.length;
        if (damage === 'different-input') {
          await assert.rejects(
            owner.inquiries.start('change', {
              ...input,
              expectedPreview: { ...input.expectedPreview, instruction: 'Replacement scope' },
            }),
            /different reviewed request/,
          );
        } else {
          if (damage === 'historical-event') {
            const path = join(inquiryPath(s, input.id), 'events/001.json');
            await json(path, { ...(await parse(path)), message: 'Rewritten history' });
          } else await rm(join(operationPath(s, input.expectedPreview.id), 'output.json'));
          const reader = await s.openOwner();
          await assert.rejects(reader.inquiries.inspect('change', input.id));
          await assert.rejects(reader.inquiries.start('change', input));
        }
        assert.equal(s.calls.length, calls);
        assert.equal(s.state.starts, 1);
      });
  },
);

test(
  'a missing original question archive cannot consume a separately reviewed native preview',
  { timeout: 30000 },
  async (t) => {
    const { s, owner, input } = await begin(t, { firstReportFact: true });
    const completed = await s.terminal(owner, input.id);
    assert.equal(completed.state, 'completed');
    const reader = await s.openOwner(),
      fresh = await s.prepare(reader);
    await rm(
      join(s.root, '.clinx/investigations/change/inputs', completed.investigation.id + '.json'),
    );
    const calls = s.calls.length;
    await assert.rejects(reader.inquiries.start('change', input), { code: 'ENOENT' });
    assert.equal(s.calls.length, calls);
    const adopted = reader.turns.acquirePreparedDelegation(
      randomUUID(),
      'change',
      fresh.input.expectedPreview,
    );
    assert.deepEqual(adopted.preview.input, fresh.input.expectedPreview);
    adopted.lease.release();
    assert.equal(
      s.state.starts,
      2,
      'neither the damaged inquiry nor the separate preview was dispatched',
    );
  },
);
