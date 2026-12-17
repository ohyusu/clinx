import { randomInt } from 'node:crypto';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { ensure, newId, Fault } from '../identity.js';
import { auditLedger, auditQueue } from './audit.js';
import { setTimeout as pause } from 'node:timers/promises';
import { contract } from './contract.js';
import { browserJourney } from './browser.js';
import { Exercise, exampleRoot, exportReservationExample, prepareRoot } from './runtime.js';
import { diagnose } from './diagnostics.js';

export const outcomesHelp = `clinx outcomes brief
clinx outcomes example NEW_DIRECTORY
clinx outcomes check [--project PACKAGE_DIRECTORY] [--browser CHROMIUM_EXECUTABLE]
Run the local reservation contract in a fresh directory. The default uses the bundled example.
Only check a trusted project. The selected server and worker execute on this machine.
Without --browser only the HTTP and queue checks run. No result implies human acceptance.`;

type Member = 0 | 1;
const State = z.object({
  remaining: z.int().nonnegative(),
  owner: z.string().min(1),
  rooms: z.array(z.string()),
  reservations: z.array(
    z.object({
      id: z.string(),
      mine: z.boolean(),
      state: z.enum(['booked', 'cancelling', 'cancelled']),
      room: z.string(),
      start: z.string(),
      end: z.string(),
    }),
  ),
  ledger: z.array(z.object({ booking: z.string(), delta: z.union([z.literal(1), z.literal(-1)]) })),
});
const ready = (condition: unknown, message: string) => ensure(condition, 'MISMATCH', message);
type Check = { name: string; elapsedMs: number };

export async function checkReservations(
  options: { project?: string | undefined; browser?: string | undefined } = {},
) {
  const source = options.project?.trim()
    ? resolve(options.project)
    : (options.project ?? exampleRoot);
  let root = '';
  let run!: Exercise, peer!: Exercise;
  const checks: Check[] = [],
    instances: string[] = [];
  const observations: {
    instance: string;
    member: Member;
    booking: string;
    status: string;
    remaining: number;
    entries: number[];
    persistedDigest: string | null;
  }[] = [];
  const epoch = Date.now();
  const clock = () => Math.floor(performance.now());
  const started = clock();
  let measuringSince = started;
  const actors: string[] = [];
  const queueEvidence: { stage: string; ids: string[]; causes: string[]; deliveryCount: number }[] =
    [];
  const timing: {
    name: string;
    budgetMs: number;
    elapsedMs: number;
    outcome: 'within-window' | 'late' | 'unconfirmed';
  }[] = [];
  const queue = (stage: string, id: string, expected: number) => {
    if (options.project) return null;
    const raw = auditQueue(root, id);
    ready(
      raw.messages.length === expected && new Set(raw.messages).size === expected,
      'Unexpected persisted delivery count',
    );
    queueEvidence.push({
      stage,
      ids: [...raw.messages],
      causes: raw.causes,
      deliveryCount: raw.messages.length,
    });
    return raw;
  };
  let phase = 'fresh installation';
  let since = started;
  let installation: Awaited<ReturnType<Exercise['install']>> | undefined;
  let browser: Awaited<ReturnType<typeof browserJourney>> | undefined;
  const next = (name: string) => {
    checks.push({ name: phase, elapsedMs: clock() - since });
    since = clock();
    phase = name;
  };
  const day = (offset: number) => new Date(epoch + offset * 86400000).toISOString().slice(0, 10);
  const offset = randomInt(3, 70),
    start = Date.parse(day(offset) + 'T' + String(randomInt(9, 14)).padStart(2, '0') + ':00:00Z');
  const iso = (minutes: number) => new Date(start + minutes * 60000).toISOString();
  const slot = (begin: number, end: number) => ({
    id: newId(),
    room: 'Cedar',
    start: iso(begin),
    end: iso(end),
  });
  const state = async (member: Member) => {
    const response = await run.request(member, 'state');
    ready(
      response.status === 200,
      'GET /api/state requires HTTP 200. Received HTTP ' + response.status + '.',
    );
    const result = State.parse(response.data);
    actors[member] ??= result.owner;
    ready(
      result.owner === actors[member] &&
        contract.policy.rooms.every((room) => result.rooms.includes(room)),
      'Account or room identity changed',
    );
    ready(
      result.remaining <= 2 &&
        new Set(result.reservations.map((r) => r.id)).size === result.reservations.length,
      'Invalid balance or duplicate booking',
    );
    const owned = new Map(
      result.reservations.filter((row) => row.mine).map((row) => [row.id, row]),
    );
    ready(
      result.ledger.every((entry) => owned.has(entry.booking)),
      'Unexpected cross-account charge',
    );
    for (const row of owned.values()) {
      const entries = result.ledger
        .filter((entry) => entry.booking === row.id)
        .map((entry) => entry.delta);
      ready(
        entries.join(',') === (row.state === 'cancelled' ? '-1,1' : '-1'),
        'Reservation and ledger lifecycle disagree',
      );
    }
    ready(
      result.remaining === 2 + result.ledger.reduce((total, row) => total + row.delta, 0),
      'Balance and ledger disagree',
    );
    return result;
  };
  const verify = async (
    member: Member,
    id: string,
    status: string,
    remaining: number,
    refunds: number,
  ) => {
    const record = await state(member);
    const rows = record.reservations.filter((row) => row.id === id && row.mine);
    ready(rows.length === 1 && rows[0]?.state === status, 'Unexpected reservation lifecycle');
    const ledger = record.ledger.filter((row) => row.booking === id);
    ready(
      record.remaining === remaining &&
        ledger.length === 1 + refunds &&
        ledger[0]?.delta === -1 &&
        ledger.filter((r) => r.delta === 1).length === refunds,
      'Unexpected charge or duplicate restoration',
    );
    const fact = {
      remaining: record.remaining,
      status: rows[0]!.state,
      entries: ledger.map((r) => r.delta),
    };
    const persistedDigest = options.project ? null : auditLedger(root, record.owner, id, fact);
    observations.push({ instance: run.instance, member, booking: id, ...fact, persistedDigest });
  };
  const exact = async (member: Member, item: ReturnType<typeof slot>) => {
    const booking = (await state(member)).reservations.find(
      (row) => row.mine && row.id === item.id,
    );
    ready(
      booking &&
        booking.room === item.room &&
        booking.start === item.start &&
        booking.end === item.end,
      'Confirmed reservation differs from the submitted room or interval',
    );
  };
  const restart = async () => {
    await run.stop();
    const instance = await run.start();
    ready(!instances.includes(instance), 'Service instance identity was reused');
    instances.push(instance);
  };
  let failure: ReturnType<typeof diagnose> | undefined;
  try {
    root = prepareRoot(source, options.browser);
    run = new Exercise(root);
    peer = new Exercise(root, run.keys);
    installation = await run.install(source);
    next('two independent members and invalid inputs');
    instances.push(await run.start());
    const first = await state(0),
      second = await state(1);
    ready(
      first.owner !== second.owner && first.remaining === 2 && second.remaining === 2,
      'Expected separate fresh accounts',
    );
    ready(
      (await run.request(null, 'state')).status === 401,
      'Expected HTTP 401 for an unauthenticated request',
    );
    ready(
      (await run.request(0, 'book', slot(30, 0))).status === 400,
      'Expected HTTP 400 for a reversed interval',
    );
    ready(
      (
        await run.request(0, 'book', {
          ...slot(0, 30),
          start: '2031-02-29T11:00:00Z',
          end: '2031-02-29T11:30:00Z',
        })
      ).status === 400,
      'Expected HTTP 400 for an invalid calendar date',
    );
    ready(
      (await run.request(1, 'book', slot(0, 241))).status === 400,
      'Expected HTTP 400 for a booking over four hours',
    );
    next('concurrent partial overlap and adjacent half-open interval');
    const otherInstance = await peer.start();
    ready(
      otherInstance !== run.instance && peer.base !== run.base,
      'Expected an independent service process',
    );
    instances.push(otherInstance);
    const requests = [slot(0, 60), slot(30, 90)] as const;
    const responses = await Promise.all([
      run.request(0, 'book', requests[0]),
      peer.request(1, 'book', requests[1]),
    ]);
    const winner = responses[0].status === 201 ? 0 : 1,
      other = winner === 0 ? 1 : 0;
    const original = requests[winner],
      conflict = responses[other];
    ready(
      responses[winner].status === 201 &&
        conflict.status === 409 &&
        conflict.data?.error === 'busy' &&
        conflict.data.alternative?.start === original.end &&
        Date.parse(conflict.data.alternative.end) === Date.parse(original.end) + 3600000,
      'Expected exactly one success and the next available time',
    );
    const peerResponse = await peer.request(winner, 'state');
    ready(
      peerResponse.status === 200,
      'Peer GET /api/state requires HTTP 200. Received HTTP ' + peerResponse.status + '.',
    );
    const peerView = State.parse(peerResponse.data);
    ready(
      peerView.reservations.length === 1 &&
        peerView.reservations[0]?.id === original.id &&
        peerView.reservations[0].mine,
      'The second process did not observe the unique winner',
    );
    await peer.stop();
    await exact(winner, original);
    const adjacent = winner === 0 ? slot(60, 90) : slot(90, 120);
    ready((await run.request(other, 'book', adjacent)).status === 201, 'Adjacent booking blocked');
    await verify(winner, original.id, 'booked', 1, 0);
    await verify(other, adjacent.id, 'booked', 1, 0);
    await exact(other, adjacent);
    next('equivalent timezone, owner boundary and idempotent replay');
    const zone = (value: string) =>
      new Date(Date.parse(value) + 3600000).toISOString().slice(0, 19) + '+01:00';
    const shifted = await run.request(other, 'book', {
      ...original,
      id: newId(),
      start: zone(original.start),
      end: zone(original.end),
    });
    ready(
      shifted.status === 409 && shifted.data?.error === 'busy',
      'Equivalent instant with an explicit UTC offset requires HTTP 409 busy. Received HTTP ' +
        shifted.status +
        (shifted.status === 409 ? ' without busy.' : '.'),
    );
    await verify(other, adjacent.id, 'booked', 1, 0);
    const foreign = await run.request(other, 'cancel', {
      id: original.id,
      owner: (await state(winner)).owner,
    });
    ready(
      foreign.status === 403,
      'Non-owner cancellation requires HTTP 403. Received HTTP ' + foreign.status + '.',
    );
    ready(
      (await run.request(winner, 'book', original)).status === 200,
      'Identical replay was not reconciled',
    );
    ready(
      (await run.request(winner, 'book', { ...original, room: 'Aster' })).status === 409,
      'Expected HTTP 409 for an existing request ID and different content',
    );
    await verify(winner, original.id, 'booked', 1, 0);
    next('restart with the original data and a new process identity');
    await restart();
    await exact(winner, original);
    await verify(winner, original.id, 'booked', 1, 0);
    await verify(other, adjacent.id, 'booked', 1, 0);
    next('credit exhaustion and independent room availability');
    const hold = { ...original, room: 'Aster', id: newId() };
    ready(
      (await run.request(winner, 'book', hold)).status === 201,
      'An independent room was blocked',
    );
    await verify(winner, hold.id, 'booked', 0, 0);
    const denied = async () => {
      const over = await run.request(winner, 'book', slot(360, 390));
      ready(
        over.status === 409 && over.data?.error === 'no-credit',
        'Expected HTTP 409 no-credit until the credit becomes reusable. Received HTTP ' +
          over.status +
          '.',
      );
    };
    await denied();
    next('member and scheduler race, new delivery identity, commit without acknowledgement');
    const [cancel, expiry] = await Promise.all([
      run.request(winner, 'cancel', { id: original.id }),
      run.worker('expire', original.id),
    ]);
    ready(cancel.status === 202, 'Cancellation should be pending');
    ready(
      expiry[0] === 202 &&
        (await run.request(winner, 'cancel', { id: original.id })).status === 202,
      'Independent cancellation intents did not remain pending',
    );
    await verify(winner, original.id, 'cancelling', 0, 0);
    await denied();
    ready(
      (await run.request(other, 'book', { ...original, id: newId() })).status === 409,
      'Pending room was released early',
    );
    const durable = queue('two intents', original.id, 2);
    if (durable)
      ready(
        durable.causes.join(',') === 'expiry,member' && new Set(durable.deliveries).size === 2,
        'Missing outbox intent',
      );
    await restart();
    await verify(winner, original.id, 'cancelling', 0, 0);
    // An independent application may coalesce equivalent cancellation intents.
    // Observe its queue size before the crash so a missing acknowledgement is still testable.
    let restoredIntents = 2;
    if (options.project) {
      next('message loss with two independent cancellation sources');
      const dropped = (await run.worker('drop')).dropped;
      ready(
        dropped === 1 || dropped === 2,
        'Expected one coalesced intent or two independently queued intents, got ' + dropped,
      );
      await verify(winner, original.id, 'cancelling', 0, 0);
      const recovery = await run.worker('reconcile');
      restoredIntents = recovery.republished;
      ready(
        restoredIntents === 1 || restoredIntents === 2,
        'Expected to republish one or two equivalent pending cancellation intents, got ' +
          restoredIntents,
      );
      const again = await run.worker('reconcile');
      ready(
        again.republished === 0,
        'A second reconciliation must report zero republished intents. Reported ' +
          again.republished +
          '.',
      );
      await verify(winner, original.id, 'cancelling', 0, 0);
      next('commit without acknowledgement after recovery');
    }
    await run.worker('replay', original.id);
    const beforeCrash = queue('before crash', original.id, 3);
    if (beforeCrash)
      ready(new Set(beforeCrash.deliveries).size === 2, 'Replay must preserve event identity');
    await run.worker('crash');
    const afterCrash = queue('commit without acknowledgement', original.id, 3);
    if (afterCrash)
      ready(
        afterCrash.messages.join() === beforeCrash?.messages.join(),
        'A crash unexpectedly acknowledged the delivery',
      );
    await verify(winner, original.id, 'cancelled', 1, 1);
    const oldBooking = await run.request(winner, 'book', original);
    ready(
      oldBooking.status === 200 && oldBooking.data?.state === 'cancelled',
      'Expected HTTP 200 and the current cancelled state on replay. Received HTTP ' +
        oldBooking.status +
        '.',
    );
    next('redelivery, reordering and delayed duplicate after legitimate reuse');
    const replacement = { ...original, id: newId() };
    ready(
      (await run.request(winner, 'book', replacement)).status === 201,
      'Credit or room not reusable',
    );
    await run.worker('replay', original.id);
    const inflight = queue('late replay after reuse', original.id, 4);
    const drained = await run.worker('reverse');
    ready(
      drained.messages.length === restoredIntents + 2 &&
        drained.messages.every((row: { booking: string }) => row.booking === original.id) &&
        new Set(drained.messages.map((row: { message: string }) => row.message)).size ===
          restoredIntents + 2 &&
        drained.messages.every((row: { applied: number }) => row.applied === 0),
      'Expected ' +
        (restoredIntents + 2) +
        ' distinct redeliveries for the cancelled booking and no additional credit. Observed ' +
        drained.messages.length +
        ' deliveries and ' +
        drained.messages.filter((r: { applied: number }) => r.applied !== 0).length +
        ' applications.',
    );
    if (inflight)
      ready(
        inflight.messages.reverse().join() ===
          drained.messages.map((m: { message: string }) => m.message).join(),
        'Delivery order was not reversed',
      );
    queue('settled', original.id, 0);
    await verify(winner, original.id, 'cancelled', 0, 1);
    await verify(winner, replacement.id, 'booked', 0, 0);
    await verify(winner, hold.id, 'booked', 0, 0);
    await denied();
    await verify(other, adjacent.id, 'booked', 1, 0);
    next('message loss, no premature success, reconciliation within ten seconds');
    const recovery = {
      name: 'reconciled credit',
      budgetMs: 10000,
      elapsedMs: 0,
      outcome: 'unconfirmed' as 'within-window' | 'late' | 'unconfirmed',
    };
    measuringSince = since;
    timing.push(recovery);
    const retry = await run.request(winner, 'cancel', { id: replacement.id });
    ready(
      retry.status === 202 && (await run.worker('drop')).dropped === 1,
      'Failed to exercise message loss',
    );
    await run.worker('drain');
    queue('lost before consumption', replacement.id, 0);
    await verify(winner, replacement.id, 'cancelling', 0, 0);
    await denied();
    ready((await run.worker('reconcile')).republished === 1, 'Missing delivery not reconciled');
    ready(
      (await run.worker('reconcile')).republished === 0,
      'Reconciliation duplicated an in-flight message',
    );
    await run.worker('replay', replacement.id);
    const consumers = await Promise.all([run.worker('drain'), run.worker('reverse')]);
    const applied = consumers.flatMap((c) => c.messages).filter((m) => m.applied === 1);
    ready(
      applied.length === 1 && applied[0].booking === replacement.id,
      'Competing consumers did not apply the effect once',
    );
    await verify(winner, replacement.id, 'cancelled', 1, 1);
    const elapsedMs = clock() - since;
    recovery.elapsedMs = elapsedMs;
    recovery.outcome = elapsedMs <= 10000 ? 'within-window' : 'late';
    ensure(elapsedMs <= 10000, 'DEADLINE', 'Credit did not converge within the observation window');
    next('valid second cancellation, no cross-member transfer');
    ready(
      (await run.request(other, 'cancel', { id: adjacent.id })).status === 202,
      'Second owner cancellation rejected',
    );
    await run.worker('drain');
    await verify(other, adjacent.id, 'cancelled', 2, 1);
    await verify(winner, replacement.id, 'cancelled', 1, 1);
    next('independent consumer and restart after a second lost message');
    ready(
      (await run.request(winner, 'cancel', { id: hold.id })).status === 202,
      'Could not cancel the remaining booking',
    );
    ready((await run.worker('drop')).dropped === 1, 'Unexpected pending work');
    await restart();
    await verify(winner, hold.id, 'cancelling', 1, 0);
    if (options.project) {
      await run.worker('reconcile');
      await run.worker('drain');
    } else {
      const start = clock();
      const window = {
        name: 'recurring consumer',
        budgetMs: 8000,
        elapsedMs: 0,
        outcome: 'unconfirmed' as 'within-window' | 'late' | 'unconfirmed',
      };
      measuringSince = start;
      timing.push(window);
      await run.withConsumer(async () => {
        for (;;) {
          const snapshot = await state(winner);
          window.elapsedMs = clock() - start;
          const status = snapshot.reservations.find((row) => row.mine && row.id === hold.id)?.state;
          if (status === 'cancelled') {
            window.outcome = window.elapsedMs <= window.budgetMs ? 'within-window' : 'late';
            break;
          }
          ensure(
            window.elapsedMs < window.budgetMs,
            'UNCONFIRMED',
            'No final ledger state observed during the waiting window',
          );
          await pause(80);
        }
      });
      ensure(
        window.outcome === 'within-window',
        'DEADLINE',
        'Consumer completed after the observation window',
      );
    }
    await verify(winner, hold.id, 'cancelled', 2, 1);
    await verify(other, adjacent.id, 'cancelled', 2, 1);
    queue('recovered after restart', hold.id, 0);
    if (options.browser) {
      next('keyboard, narrow viewport, conflict choice, lost reply and offline recovery');
      browser = await browserJourney(run, resolve(options.browser), day(offset + 3), verify);
    }
    next('installed bytes unchanged and processes stopped');
    await run.stop();
    run.verifyInstalled(installation.installed);
    run.verifySource(source, installation.source);
    next('complete');
  } catch (error) {
    if (timing.at(-1)?.outcome === 'unconfirmed')
      timing.at(-1)!.elapsedMs = clock() - measuringSince;
    failure = diagnose(error, phase, clock() - since);
  } finally {
    const stops = await Promise.allSettled([run?.stop(), peer?.stop()]);
    for (const stop of stops) {
      if (stop.status === 'rejected') failure ??= diagnose(stop.reason, phase, clock() - since);
    }
    if (root) {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        failure ??= diagnose(
          new Fault('UNCONFIRMED', 'Temporary data removal was not confirmed'),
          'cleanup',
          clock() - since,
        );
      }
    }
  }
  return {
    verdict: failure ? 'failed' : browser ? 'passed' : 'partial',
    contract: contract.id,
    verification: options.project ? 'public-adapter' : 'public-adapter-and-read-only-sqlite',
    queueEvidence,
    timing,
    serviceProcesses: instances.length,
    npmSteps: run?.npmSteps ?? [],
    installation,
    instances,
    scenarioDay: day(offset),
    observations,
    checks,
    elapsedMs: clock() - started,
    browser: browser ?? 'unobserved',
    failure: failure ?? null,
    acceptance: 'unassessed',
    effect: 'unassessed',
  };
}

export async function outcomesCommand(args: string[]): Promise<unknown> {
  if (!args.length || args[0] === '--help' || args[0] === 'help') return outcomesHelp;
  if (args.length === 1 && args[0] === 'brief') return contract;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { project: { type: 'string' }, browser: { type: 'string' } },
  });
  if (positionals[0] === 'example' && positionals.length === 2 && !Object.keys(values).length)
    return exportReservationExample(positionals[1]!);
  if (
    positionals[0] === 'check' &&
    positionals.length === 1 &&
    Object.values(values).every((x) => x.trim())
  )
    return checkReservations(values);
  throw Error('See clinx outcomes help');
}
