import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { delegationFixture, call, waitFor } from './investigation-delegation-fixture.mjs';
import { json } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { archiveInvestigation } from './investigation-fixtures.mjs';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { taskHandoff } from '../dist/task-handoff.js';

const input = (s) => ({
  id: s.delegationId,
  operation: s.origin.operation,
  expectedReportDigest: s.origin.reportDigest,
});
const parse = async (path) => JSON.parse(await readFile(path, 'utf8'));

async function archiveFiles(root) {
  const files = {};
  async function visit(path) {
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      const relative = path + '/' + entry.name;
      if (entry.isDirectory()) await visit(relative);
      else {
        const absolute = join(root, relative);
        files[relative] = {
          digest: sha256(await readFile(absolute)),
          mtimeMs: (await stat(absolute)).mtimeMs,
        };
      }
    }
  }
  await visit('.clinx/investigation-delegations');
  await visit('.clinx/browser-host-operations');
  return files;
}

async function completed(t, options = { empty: true }) {
  const s = await delegationFixture(t, options),
    review = await s.openReview();
  const started = await call(review, '/api/investigation-delegations', input(s));
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const result = await waitFor(async () => {
    if (s.state.error) throw s.state.error;
    const current = await review.owner.investigations.inspect('change', s.delegationId);
    if (['completed', 'failed', 'unknown', 'stopped'].includes(current.state)) return current;
  });
  assert.equal(result.state, 'completed', JSON.stringify(result));
  const directory = join(s.root, '.clinx/investigation-delegations/change', s.delegationId),
    claims = [];
  for (const name of (await readdir(join(directory, 'claims'))).sort())
    claims.push(await parse(join(directory, 'claims', name)));
  return { s, review, result, directory, claims };
}

async function rejectedWithoutCalls(s, owner, action, pattern) {
  const calls = s.calls.length,
    starts = s.state.starts;
  await assert.rejects(action, pattern);
  assert.equal(s.calls.length, calls, 'archive rejection must not contact the native host');
  assert.equal(s.state.starts, starts, 'archive rejection must not send another native turn');
  assert.equal(s.state.error, null);
  // A rejected read also leaves the owner alive; stopping it never replays work.
  assert.ok(owner.investigations);
}

test(
  'an owned completed event cannot be rewritten while preserving all budget counters',
  { timeout: 30000 },
  async (t) => {
    const { s, review, directory } = await completed(t),
      events = (await readdir(join(directory, 'events'))).sort(),
      path = join(directory, 'events', events.at(-1)),
      event = await parse(path);
    await json(path, { ...event, message: 'A replacement message with identical budgets' });
    await rejectedWithoutCalls(
      s,
      review.owner,
      () => review.owner.investigations.inspect('change', s.delegationId),
      /records changed on disk/,
    );
    const calls = s.calls.length;
    const summary = await review.owner.investigations.summary('change');
    assert.equal(summary.state, 'unavailable');
    assert.equal(summary.delegation, s.delegationId);
    assert.equal(summary.advancing, false);
    assert.equal(summary.operations.length, 0);
    assert.equal(s.calls.length, calls, 'a damaged summary does not contact the native host');
    await rejectedWithoutCalls(
      s,
      review.owner,
      () => review.owner.investigations.start('change', input(s)),
      /records changed on disk/,
    );
  },
);

test(
  'another owner rejects a changed earlier event instead of treating a broken hashchain as progress',
  { timeout: 30000 },
  async (t) => {
    const { s, directory } = await completed(t),
      other = await s.openReview(),
      path = join(directory, 'events/001.json'),
      event = await parse(path);
    await json(path, { ...event, message: 'Changed historical message' });
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.inspect('change', s.delegationId),
      /journal binding mismatch/,
    );
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.start('change', input(s)),
      /journal binding mismatch/,
    );
  },
);

test(
  'a final latestReport must name the exact completed successor even when the budget is unchanged',
  { timeout: 30000 },
  async (t) => {
    const { s, directory, result } = await completed(t, {}),
      other = await s.openReview(),
      events = (await readdir(join(directory, 'events'))).sort(),
      path = join(directory, 'events', events.at(-1)),
      event = await parse(path);
    assert.ok(result.latestReport);
    await json(path, {
      ...event,
      latestReport: { operation: s.origin.operation, reportDigest: s.origin.reportDigest },
    });
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.inspect('change', s.delegationId),
      /latest report does not match/,
    );
  },
);

const missing = [
  {
    name: 'parsed plan',
    path: ({ directory, claims }) => join(directory, 'plans', claims[0].operation + '.json'),
    error: /no intact final native result/,
  },
  {
    name: 'exact prepared operation',
    path: ({ directory, claims }) => join(directory, 'prepared', claims[0].operation + '.json'),
    error: /no exact prepared record/,
  },
  {
    name: 'native output',
    path: ({ s, claims }) =>
      join(s.root, '.clinx/browser-host-operations/change', claims[0].operation, 'output.json'),
    error: /archive binding mismatch|incomplete/,
  },
  {
    name: 'native request',
    path: ({ s, claims }) =>
      join(s.root, '.clinx/browser-host-operations/change', claims[0].operation, 'request.json'),
    error: /no intact final native result/,
  },
  {
    name: 'delegation request',
    path: ({ directory }) => join(directory, 'request.json'),
    error: /ENOENT/,
  },
];
for (const item of missing)
  test(
    'a completed archive missing its ' + item.name + ' is rejected without replay',
    { timeout: 30000 },
    async (t) => {
      const ready = await completed(t),
        { s } = ready,
        other = await s.openReview();
      await rm(item.path(ready));
      await rejectedWithoutCalls(
        s,
        other.owner,
        () => other.owner.investigations.inspect('change', s.delegationId),
        item.error,
      );
      await rejectedWithoutCalls(
        s,
        other.owner,
        () => other.owner.investigations.start('change', input(s)),
        item.error,
      );
    },
  );

for (const missingRecord of ['request', 'plan'])
  test(
    `a completed chain cannot describe a missing earlier ${missingRecord} as a preparation window`,
    { timeout: 30000 },
    async (t) => {
      const { s, review, directory, claims } = await completed(t, {}),
        other = await s.openReview(),
        path =
          missingRecord === 'request'
            ? join(
                s.root,
                '.clinx/browser-host-operations/change',
                claims[0].operation,
                'request.json',
              )
            : join(directory, 'plans', claims[0].operation + '.json');
      assert.equal(claims.length, 3);
      await rm(path);
      const calls = s.calls.length;
      for (const owner of [review.owner, other.owner]) {
        const summary = await owner.investigations.summary('change');
        assert.equal(summary.state, 'unavailable');
        assert.equal(summary.operations.length, 0);
        assert.match(summary.issue, /no intact completed predecessor/);
      }
      assert.equal(s.calls.length, calls);
      assert.equal(s.state.starts, 3);
    },
  );

test(
  'summary preserves every exact native request and distinguishes retained ownership from progress',
  { timeout: 30000 },
  async (t) => {
    const { s, review, claims } = await completed(t, {}),
      other = await s.openReview();
    // Navigation reads must not turn into current-project inspection.
    await rm(join(s.root, 'clinx.config.json'));
    await rm(join(s.root, 'src/version.json'));
    const calls = s.calls.length;
    const owned = await review.owner.investigations.summary('change');
    assert.equal(owned.scope, 'last-owner');
    assert.equal(owned.ownerPresent, true);
    assert.equal(owned.advancing, false);
    assert.equal(owned.currentOperation, null);
    assert.equal(owned.state, 'completed');
    assert.equal(owned.operations.length, claims.length);
    for (const [index, operation] of owned.operations.entries()) {
      const request = await parse(
        join(s.root, '.clinx/browser-host-operations/change', operation.id, 'request.json'),
      );
      assert.equal(operation.id, claims[index].operation);
      assert.equal(operation.requestDigest, sha256(canonical(request)));
      assert.equal(operation.stage, claims[index].stage);
      assert.deepEqual(operation.predecessor, claims[index].predecessor);
      assert.deepEqual(operation.readiness, {
        claim: 'retained',
        prepared: 'available',
        request: 'available',
        acknowledgement: 'available',
        result: 'available',
      });
    }
    const historical = await other.owner.investigations.summary('change');
    assert.equal(historical.scope, 'single-archive');
    assert.equal(historical.ownerPresent, false);
    assert.equal(historical.advancing, false);
    assert.equal(historical.state, 'completed');
    assert.deepEqual(historical.operations, owned.operations);
    assert.equal(s.calls.length, calls);
  },
);

test(
  'a different process never selects a newest successful delegation from multiple archives',
  { timeout: 30000 },
  async (t) => {
    const { s, review } = await completed(t),
      other = await s.openReview();
    await mkdir(join(s.root, '.clinx/investigation-delegations/change', randomUUID()));
    const calls = s.calls.length;
    const unknownSelection = await other.owner.investigations.summary('change');
    assert.equal(unknownSelection.state, 'unavailable');
    assert.equal(unknownSelection.delegation, null);
    assert.match(unknownSelection.issue, /Multiple archived delegations/);
    const local = await review.owner.investigations.summary('change');
    assert.equal(local.delegation, s.delegationId, 'local explicit identity remains available');
    assert.equal(local.scope, 'last-owner');
    assert.equal(s.calls.length, calls);
  },
);

test(
  'copying a completed delegation archive into another task does not transfer its identity',
  { timeout: 30000 },
  async (t) => {
    const { s, directory } = await completed(t),
      other = await s.openReview();
    await cp(directory, join(s.root, '.clinx/investigation-delegations/another', s.delegationId), {
      recursive: true,
    });
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.inspect('another', s.delegationId),
      /identity mismatch/,
    );
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.start('another', input(s)),
      /identity mismatch/,
    );
  },
);

test(
  'a retained request whose origin differs from its exact delegated input is rejected',
  { timeout: 30000 },
  async (t) => {
    const { s, directory } = await completed(t),
      other = await s.openReview(),
      path = join(directory, 'request.json'),
      request = await parse(path);
    await json(path, { ...request, origin: { ...request.origin, operation: randomUUID() } });
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.inspect('change', s.delegationId),
      /identity mismatch/,
    );
    await rejectedWithoutCalls(
      s,
      other.owner,
      () => other.owner.investigations.start('change', input(s)),
      /identity mismatch/,
    );
  },
);

test(
  'the exact report pointer cannot silently redirect recovery to a different delegation',
  { timeout: 30000 },
  async (t) => {
    const { s } = await completed(t),
      other = await s.openReview(),
      path = join(
        s.root,
        '.clinx/investigation-delegations/change/origins',
        s.origin.operation + '-' + s.origin.reportDigest + '.json',
      ),
      pointer = await parse(path);
    await json(path, { ...pointer, id: randomUUID() });
    await rejectedWithoutCalls(
      s,
      other.owner,
      () =>
        other.owner.investigations.availability(
          'change',
          s.origin.operation,
          s.origin.reportDigest,
        ),
      /advance pointer binding mismatch/,
    );
  },
);

test(
  'two independent owners cannot claim another successor from a report already advanced by the completed run',
  { timeout: 30000 },
  async (t) => {
    const { s, result } = await completed(t, {}),
      first = await s.openReview(),
      second = await s.openReview();
    assert.equal(s.state.starts, 3);
    assert.ok(result.latestReport);
    const reference = result.latestReport,
      before = s.calls.length,
      current = await Promise.all(
        [first, second].map((review) =>
          review.owner.investigations.availability(
            'change',
            reference.operation,
            reference.reportDigest,
          ),
        ),
      );
    for (const state of current) {
      assert.equal(state.available, false);
      assert.equal(state.current.id, s.delegationId);
      assert.equal(state.current.ownerPresent, false);
      assert.deepEqual(state.current.latestReport, reference);
    }
    const attempts = await Promise.allSettled(
      [first, second].map((review) =>
        review.owner.investigations.start('change', {
          id: randomUUID(),
          operation: reference.operation,
          expectedReportDigest: reference.reportDigest,
        }),
      ),
    );
    for (const attempt of attempts) {
      assert.equal(attempt.status, 'rejected');
      assert.match(String(attempt.reason), /cannot start another delegation/);
    }
    assert.equal(
      s.calls.length,
      before,
      'competing successors never read or resume the native host',
    );
    assert.equal(s.state.starts, 3, 'the existing successor operation is not dispatched twice');
  },
);

test(
  'a four-turn final report retains its exact producer for the live owner and another owner without reserving a successor',
  { timeout: 30000 },
  async (t) => {
    const { s, review, result } = await completed(t, { secondCycleNovel: true }),
      other = await s.openReview(),
      reference = result.latestReport;
    assert.equal(s.state.starts, 4);
    assert.equal(result.cycles, 2);
    const advance = join(
      s.root,
      '.clinx/investigation-delegations/change/advances',
      reference.operation + '-' + reference.reportDigest,
    );
    await assert.rejects(() => stat(advance), { code: 'ENOENT' });
    const files = await archiveFiles(s.root),
      calls = s.calls.length;
    for (const [owner, ownerPresent] of [
      [review.owner, true],
      [other.owner, false],
    ]) {
      const value = await owner.investigations.availability(
        'change',
        reference.operation,
        reference.reportDigest,
      );
      assert.equal(value.available, false);
      assert.equal(value.current.id, s.delegationId);
      assert.equal(value.current.state, 'completed');
      assert.equal(value.current.ownerPresent, ownerPresent);
      assert.equal(value.current.cycles, 2);
      assert.deepEqual(value.current.latestReport, reference);
    }
    assert.deepEqual(
      await archiveFiles(s.root),
      files,
      'viewing a producer is read-only and does not reserve its successor',
    );
    assert.equal(s.calls.length, calls);
    assert.equal(s.state.starts, 4);
  },
);

test(
  'final-report producer lookup rejects missing or mismatched bindings instead of offering another start',
  { timeout: 30000 },
  async (t) => {
    const { s, review, result, claims } = await completed(t, { secondCycleNovel: true }),
      other = await s.openReview(),
      reference = result.latestReport,
      previous = claims.at(-1).predecessor,
      path = join(
        s.root,
        '.clinx/investigation-delegations/change/advances',
        previous.operation + '-' + previous.reportDigest,
      ),
      ownerPath = join(path, 'owner.json'),
      claimPath = join(path, 'analysis.json'),
      ownerBytes = await readFile(ownerPath),
      claimBytes = await readFile(claimPath);
    const cases = [
      { name: 'missing owner', remove: [ownerPath] },
      { name: 'missing analysis', remove: [claimPath] },
      { name: 'both pointers missing', remove: [ownerPath, claimPath] },
      { name: 'different producer request', mutate: { requestDigest: 'f'.repeat(64) } },
      {
        name: 'different predecessor',
        mutate: {
          predecessor: { operation: s.origin.operation, reportDigest: s.origin.reportDigest },
        },
      },
      { name: 'different analysis operation', mutate: { operation: randomUUID() } },
    ];
    for (const item of cases) {
      if (item.remove) for (const file of item.remove) await rm(file);
      if (item.mutate) await json(claimPath, { ...JSON.parse(claimBytes), ...item.mutate });
      const files = await archiveFiles(s.root),
        calls = s.calls.length;
      for (const owner of [review.owner, other.owner]) {
        await assert.rejects(
          () =>
            owner.investigations.availability(
              'change',
              reference.operation,
              reference.reportDigest,
            ),
          /missing|mismatch|binding|incomplete|ENOENT/,
          item.name,
        );
        await assert.rejects(
          () =>
            owner.investigations.start('change', {
              id: randomUUID(),
              operation: reference.operation,
              expectedReportDigest: reference.reportDigest,
            }),
          /missing|mismatch|binding|incomplete|ENOENT/,
          item.name,
        );
      }
      assert.deepEqual(
        await archiveFiles(s.root),
        files,
        item.name + ' must not repair or reserve records',
      );
      assert.equal(s.calls.length, calls);
      assert.equal(s.state.starts, 4);
      await writeFile(ownerPath, ownerBytes);
      await writeFile(claimPath, claimBytes);
    }
    await assert.rejects(
      () => other.owner.investigations.availability('change', reference.operation, 'e'.repeat(64)),
      /Selected investigation report changed/,
    );
  },
);

test(
  'a manual report sharing the exact predecessor is not attributed to its other analysis producer',
  { timeout: 30000 },
  async (t) => {
    const { s, result, claims } = await completed(t, { secondCycleNovel: true }),
      other = await s.openReview(),
      previous = claims.at(-1).predecessor,
      investigation = await taskHandoff(s.root, 'change', {
        purpose: 'investigate',
        investigation: s.prepared.selection,
        investigationPrevious: previous,
      }),
      manual = await archiveInvestigation(
        { ...s, investigation, report: { ...s.report, basisDigest: investigation.digest } },
        { input: { investigationPrevious: previous } },
      ),
      report = await readInvestigationArchive(s.root, 'change', manual.operation),
      files = await archiveFiles(s.root),
      calls = s.calls.length;
    assert.notEqual(manual.operation, result.latestReport.operation);
    const value = await other.owner.investigations.availability(
      'change',
      manual.operation,
      report.reportDigest,
    );
    assert.equal(value.current, null);
    assert.equal(value.available, true);
    assert.deepEqual(await archiveFiles(s.root), files);
    assert.equal(s.calls.length, calls);
    assert.equal(s.state.starts, 4);
  },
);

test(
  'a selected report own advance remains authoritative before the report producer fallback',
  { timeout: 30000 },
  async (t) => {
    const { s, result, claims } = await completed(t, { secondCycleNovel: true }),
      other = await s.openReview(),
      reference = result.latestReport,
      previous = claims.at(-1).predecessor,
      oldOwner = await parse(
        join(
          s.root,
          '.clinx/investigation-delegations/change/advances',
          previous.operation + '-' + previous.reportDigest,
          'owner.json',
        ),
      ),
      path = join(
        s.root,
        '.clinx/investigation-delegations/change/advances',
        reference.operation + '-' + reference.reportDigest,
        'owner.json',
      );
    await json(path, { ...oldOwner, predecessor: reference, delegation: randomUUID() });
    const files = await archiveFiles(s.root),
      calls = s.calls.length;
    await assert.rejects(
      () =>
        other.owner.investigations.availability(
          'change',
          reference.operation,
          reference.reportDigest,
        ),
      /ENOENT/,
    );
    assert.deepEqual(await archiveFiles(s.root), files);
    assert.equal(s.calls.length, calls);
  },
);

test(
  'a producer pointer cannot borrow a valid delegation request for an unrelated predecessor',
  { timeout: 30000 },
  async (t) => {
    const { s, claims } = await completed(t, { secondCycleNovel: true }),
      other = await s.openReview(),
      manualPredecessor = await archiveInvestigation(s),
      previousReport = await readInvestigationArchive(
        s.root,
        'change',
        manualPredecessor.operation,
      ),
      previous = { operation: previousReport.operation, reportDigest: previousReport.reportDigest },
      investigation = await taskHandoff(s.root, 'change', {
        purpose: 'investigate',
        investigation: s.prepared.selection,
        investigationPrevious: previous,
      }),
      manual = await archiveInvestigation(
        { ...s, investigation, report: { ...s.report, basisDigest: investigation.digest } },
        { input: { investigationPrevious: previous } },
      ),
      report = await readInvestigationArchive(s.root, 'change', manual.operation),
      original = claims.at(-1).predecessor,
      owner = await parse(
        join(
          s.root,
          '.clinx/investigation-delegations/change/advances',
          original.operation + '-' + original.reportDigest,
          'owner.json',
        ),
      );
    await json(
      join(
        s.root,
        '.clinx/investigation-delegations/change/advances',
        previous.operation + '-' + previous.reportDigest,
        'owner.json',
      ),
      { ...owner, predecessor: previous },
    );
    const files = await archiveFiles(s.root),
      calls = s.calls.length;
    await assert.rejects(
      () =>
        other.owner.investigations.availability('change', manual.operation, report.reportDigest),
      /producer request binding mismatch/,
    );
    assert.deepEqual(await archiveFiles(s.root), files);
    assert.equal(s.calls.length, calls);
    assert.equal(s.state.starts, 4);
  },
);

test(
  'missing producer pointers use a bounded exact claim search and reject duplicate identities',
  { timeout: 30000 },
  async (t) => {
    const { s, result, claims } = await completed(t, { secondCycleNovel: true }),
      other = await s.openReview(),
      reference = result.latestReport,
      claim = claims.at(-1),
      previous = claim.predecessor,
      path = join(
        s.root,
        '.clinx/investigation-delegations/change/advances',
        previous.operation + '-' + previous.reportDigest,
      );
    await rm(join(path, 'owner.json'));
    await rm(join(path, 'analysis.json'));
    const duplicate = randomUUID(),
      base = join(s.root, '.clinx/investigation-delegations/change');
    await json(join(base, duplicate, 'claims/001.json'), { ...claim, delegation: duplicate });
    let files = await archiveFiles(s.root),
      calls = s.calls.length;
    await assert.rejects(
      () =>
        other.owner.investigations.availability(
          'change',
          reference.operation,
          reference.reportDigest,
        ),
      /producer claim identity is ambiguous/,
    );
    assert.deepEqual(await archiveFiles(s.root), files);
    assert.equal(s.calls.length, calls);
    await rm(join(base, duplicate), { recursive: true });
    for (let index = 0; index < 65; index++) await mkdir(join(base, randomUUID()));
    files = await archiveFiles(s.root);
    calls = s.calls.length;
    await assert.rejects(
      () =>
        other.owner.investigations.availability(
          'change',
          reference.operation,
          reference.reportDigest,
        ),
      /exceeds the bounded producer lookup/,
    );
    assert.deepEqual(await archiveFiles(s.root), files);
    assert.equal(s.calls.length, calls);
    assert.equal(s.state.starts, 4);
  },
);
