// Loopback companion to team-load.mjs. Reuse the real team service and the
// same populated database. Client, server and validators share one event loop.
import { Agent, request } from 'node:http';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { debuglog, isDeepStrictEqual as equal } from 'node:util';
import { digest, newId } from '../dist/identity.js';
import { serve } from '../dist/server.js';

const limit = 800;
const deadline = 15000;
const round = (n) => Math.round(n * 1000) / 1000;
const artifact = digest('output');
const candidate = digest({
  configuration: digest('config'),
  components: [{ id: 'app', source: digest('source'), recipe: digest('recipe'), artifact }],
});
const operator = (i) => 'operator-' + (i % 20);
const item = (i) => 'item-' + i;

function check(condition, stage) {
  // Never include credentials, headers, response bodies or driver errors in reports.
  if (!condition) throw new Error('Team HTTP workload failed at ' + stage);
}

function metrics(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const samples = sorted.length;
  check(samples > 0 && sorted.every((v) => Number.isFinite(v) && v >= 0), 'timing');
  const q = (fraction) => sorted[Math.ceil(samples * fraction) - 1];
  return {
    samples,
    p50: round(q(0.5)),
    p95: round(q(0.95)),
    p99: round(q(0.99)),
    max: round(q(1)),
    p95WithinLimit: q(0.95) <= limit,
  };
}

// Explicit direct agent, no proxy, redirect or retry. The deadline spans
// connection setup through body consumption, including the first burst.
function exchange(agent, port, project, identity, path, command) {
  const signal = AbortSignal.timeout(deadline);
  return new Promise((resolve, reject) => {
    const payload = command && JSON.stringify(command);
    const req = request(
      {
        agent,
        host: '127.0.0.1',
        port,
        path,
        signal,
        method: command ? 'POST' : 'GET',
        headers: {
          authorization: 'Bearer ' + identity.token,
          origin: 'http://127.0.0.1:' + port,
          'x-clinx-project': project,
          ...(command
            ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('error', reject);
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 2 * 1024 * 1024) res.destroy(new Error('Response limit'));
          else chunks.push(chunk);
        });
        res.on('end', () => {
          if (
            !res.complete ||
            res.statusCode !== 200 ||
            res.headers['cache-control'] !== 'no-store' ||
            res.headers['content-type']?.split(';')[0] !== 'application/json'
          )
            return reject();
          try {
            resolve(
              JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))),
            );
          } catch {
            reject();
          }
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  }).catch(() => {
    throw new Error(
      'Team HTTP ' + (signal.aborted ? 'timeout' : 'transport, status or JSON failure'),
    );
  });
}

function verifyResult(value, project, index, previous) {
  const work = item(index);
  const { work: w, cells, issues } = value;
  check(
    w.project === project &&
      w.work === work &&
      previous.work === work &&
      w.author === operator(index) &&
      w.rev === 1 &&
      w.window === 1 &&
      w.candidate === candidate &&
      w.candidate === previous.candidate &&
      w.rev === previous.rev &&
      w.window === previous.window,
    'work target',
  );
  // A read overlapping this round's feedback may see either complete snapshot.
  check(
    (w.seq === previous.seq || (index < 20 && w.seq === previous.seq + 1)) &&
      issues.length === w.seq - 3 &&
      issues.every(
        (q, i) =>
          q.opened === i + 4 &&
          q.reporter === operator(index) &&
          q.candidate === candidate &&
          q.rev === 1 &&
          q.resolved === null,
      ),
    'snapshot',
  );
  check(
    value.ready === true &&
      value.accepted === false &&
      value.complete === true &&
      value.independent === true &&
      value.mayReview === false &&
      value.passing === 1 &&
      value.required === 1 &&
      cells.length === 1 &&
      cells[0].state === 'pass' &&
      cells[0].excluded.length === 0 &&
      cells[0].facts.length === 250,
    'result',
  );
  const policy = digest({ rev: w.rev, goal: w.goal });
  for (const [slot, f] of cells[0].facts.entries()) {
    check(
      f.route === work &&
        f.reference === digest([work, slot]) &&
        f.check === 'rows' &&
        f.combination === 'preview' &&
        f.producer === 'judge' &&
        f.method === 'automated' &&
        f.outcome === 'pass' &&
        f.actual === 'Matched' &&
        f.event === 3 &&
        f.rev === 1 &&
        f.window === 1 &&
        f.candidate === candidate &&
        f.policy === policy &&
        f.loaded.length === 1 &&
        f.loaded[0].id === 'app' &&
        f.loaded[0].artifact === artifact,
      'observation',
    );
  }
}

function feedback(previous) {
  return {
    requestId: newId(),
    work: previous.work,
    rev: previous.rev,
    expected: previous.seq,
    window: previous.window,
    candidate: previous.candidate,
    type: 'feedback',
    issue: { check: 'rows', combination: 'preview', description: 'Check the last item' },
  };
}

function verifyReceipt(value, command, index) {
  check(
    Number.isSafeInteger(value.at) &&
      value.at > 0 &&
      equal(value, {
        requestId: command.requestId,
        work: item(index),
        actor: operator(index),
        epoch: 1,
        seq: command.expected + 1,
        rev: 1,
        candidate,
        window: 1,
        at: value.at,
        type: 'feedback',
      }),
    'write receipt',
  );
}

function summary(rows) {
  const values = (key) => metrics(rows.flatMap((row) => row[key]));
  return { readMs: values('read'), writeMs: values('write'), receiptMs: values('receipt') };
}

export async function httpBursts({
  db,
  project,
  writers,
  readers,
  receipts,
  rounds,
  units,
  guard,
}) {
  check(
    writers.length === 20 &&
      readers.length === 100 &&
      receipts.length === units &&
      [2, 6].includes(rounds),
    'workload',
  );
  // Node's HTTP debug trace can print headers outside the test's own reporter.
  check(
    !debuglog('http').enabled && !debuglog('net').enabled,
    'disable HTTP and NET debug logging',
  );
  const identities = [...readers, ...writers];
  check(
    identities.every((id) => id.mode === 'team') &&
      new Set(identities.map((id) => id.token)).size === 120,
    'identities',
  );
  const agent = new Agent({
    keepAlive: true,
    maxSockets: 120,
    maxTotalSockets: 120,
    maxFreeSockets: 120,
  });
  const server = await serve({ db, project, team: true, port: 0 });
  const rows = [];
  let active = 0,
    peakSubmitted = 0;
  const call = (who, path, body) => exchange(agent, server.port, project, who, path, body);
  async function timed(samples, who, build) {
    peakSubmitted = Math.max(peakSubmitted, ++active);
    const start = performance.now();
    try {
      const [path, command] = build();
      const value = await call(who, path, command);
      const ms = performance.now() - start;
      check(ms <= deadline, 'deadline');
      samples.push(ms);
      return { command, value };
    } finally {
      active--;
    }
  }
  try {
    check(server.origin === 'http://127.0.0.1:' + server.port, 'origin');
    for (let n = 0; n < rounds; n++) {
      guard();
      await sleep(125);
      const read = [],
        write = [],
        receipt = [],
        calls = [];
      const start = performance.now();
      for (let j = 0; j < 20; j++) {
        const i = (j + n) % 20;
        for (let k = 0; k < 5; k++) {
          const actor = i * 5 + k;
          const index = (actor * 37 + n * 101) % units;
          calls.push(
            timed(read, readers[actor], () => ['/api/works/' + item(index) + '/result']).then(
              ({ value }) => ({ index, value }),
            ),
          );
        }
        calls.push(
          timed(write, writers[i], () => ['/api/commands', feedback(receipts[i])]).then(
            ({ command, value }) => ({ index: i, command, value }),
          ),
        );
      }
      const results = await Promise.all(calls);
      const wallMs = performance.now() - start;
      // Hash every fact after all responses have been consumed so verification
      // does not artificially stall other requests in this same process.
      const saved = Array(20);
      for (const { command, value, index } of results) {
        if (!command) verifyResult(value, project, index, receipts[index]);
        else {
          verifyReceipt(value, command, index);
          saved[index] = value;
        }
      }
      guard();
      const lookupStart = performance.now();
      const confirmed = await Promise.all(
        writers.map((writer, i) =>
          timed(receipt, writer, () => ['/api/operations/' + saved[i].requestId]),
        ),
      );
      const receiptWallMs = performance.now() - lookupStart;
      check(
        confirmed.every(({ value }, i) => equal(value, saved[i])),
        'original receipt lookup',
      );
      check(
        read.length === 100 && write.length === 20 && receipt.length === 20 && active === 0,
        'sample counts',
      );
      saved.forEach((value, i) => {
        receipts[i] = value;
      });
      rows.push({ read, write, receipt, wallMs, receiptWallMs });
    }
    // Verify the mapping of all independent principals without warming up the
    // measured HTTP connections before the first mixed round.
    guard();
    await Promise.all(
      identities.map(async (who, i) => {
        const me = await call(who, '/api/me');
        check(
          me.team === true &&
            me.project === project &&
            me.epoch === 1 &&
            me.actor === (i < 100 ? 'reader-' + i : operator(i - 100)) &&
            equal(me.roles, [i < 100 ? 'reader' : 'contributor']) &&
            !me.accessLimit &&
            !me.projectExpiresAt,
          'caller',
        );
      }),
    );
    check(peakSubmitted === 120, 'concurrency');
    const totals = summary(rows);
    return {
      scope:
        'Loopback HTTP with a populated database and a shared event loop. Request construction through JSON parsing. Separate receipt lookup. No production or device verdict.',
      peakSubmitted,
      rounds,
      verifiedIdentities: identities.length,
      verifiedFacts: rounds * 100 * 250,
      deadlineMs: deadline,
      ...totals,
      localBudget: {
        p95LimitMs: limit,
        readWithinLimit: totals.readMs.p95WithinLimit,
        writeWithinLimit: totals.writeMs.p95WithinLimit,
        receiptWithinLimit: totals.receiptMs.p95WithinLimit,
      },
      byRound: rows.map((row, i) => ({
        round: i + 1,
        wallMs: round(row.wallMs),
        receiptWallMs: round(row.receiptWallMs),
        ...summary([row]),
      })),
      unexpectedErrors: 0,
    };
  } finally {
    agent.destroy();
    await server.close();
  }
}
