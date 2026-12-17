import type { Page } from 'playwright-core';
import { setTimeout as pause } from 'node:timers/promises';
import { ensure, digest, Fault } from '../identity.js';
import type { Exercise } from './runtime.js';
import { execution, Unconfirmed } from './diagnostics.js';

type Verify = (
  member: 0 | 1,
  id: string,
  status: string,
  remaining: number,
  refunds: number,
) => Promise<void>;
export async function browserJourney(
  run: Exercise,
  executablePath: string,
  day: string,
  verify: Verify,
) {
  const launched = performance.now();
  const timeout = 15000;
  const { chromium } = await import('playwright-core');
  const browser = await chromium
    .launch({ executablePath, headless: true, timeout })
    .catch((error) => {
      const state =
        error instanceof Error && error.name === 'TimeoutError' ? 'timed-out' : 'unknown';
      throw new Unconfirmed(execution('Chromium launch', timeout, launched, state));
    });
  const events: { member: 0 | 1; request: string; operation: string | null }[] = [];
  let mismatch = false,
    overflow = false;
  async function memberPage(member: 0 | 1) {
    const page = await browser.newPage({
      viewport: member === 0 ? { width: 365, height: 760 } : { width: 1040, height: 800 },
      serviceWorkers: 'block',
      timezoneId: member === 0 ? 'Asia/Shanghai' : 'America/Chicago',
    });
    page.setDefaultTimeout(6000);
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === run.base ? route.continue() : route.abort(),
    );
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (!path.startsWith('/api/')) return;
      if (events.length >= 512) {
        overflow = true;
        return;
      }
      const method = request.method();
      const name = method + ' ' + path;
      events.push({
        member,
        request: ['GET /api/state', 'POST /api/book', 'POST /api/cancel'].includes(name)
          ? name
          : 'other API request',
        operation: method === 'POST' ? digest(request.postData() ?? '') : null,
      });
    });
    page.on('response', (response) => {
      if (
        new URL(response.url()).origin !== run.base ||
        response.headers()['x-room-instance'] !== run.instance
      )
        mismatch = true;
    });
    await page.goto(run.base + '/#' + run.keys[member]);
    await page.locator('#controls:enabled').waitFor();
    await page.locator('#day').fill(day);
    await page.locator('#room').selectOption('Willow');
    await page.locator('#start').fill('11:30');
    return page;
  }
  const own = (page: Page) =>
    page
      .locator('[data-booking]')
      .filter({ hasText: 'Your reservation', has: page.getByRole('button') });
  const settled = async (page: Page, id: string) => {
    const row = page.locator('[data-booking="' + id + '"]');
    // A visible cancelled entry is valid history. It must not still offer an action.
    await row
      .filter({ hasNot: page.getByText(/^Cancelled(?:\b|$)/i) })
      .waitFor({ state: 'hidden' });
    ensure(
      !(await row.locator('button:visible').count()) &&
        !(await row.getByText('Cancellation pending', { exact: true }).isVisible()),
      'STALE',
      'A cancelled row still offers cancellation or claims a pending change',
    );
  };
  const identity = async (page: Page) => {
    const id = await own(page).getAttribute('data-booking');
    ensure(id && /^[-a-z0-9]{8,64}$/i.test(id), 'IDENTITY', 'Missing reservation identity');
    return id;
  };
  const balance = async (page: Page, value: string) => {
    await page
      .locator('#balance')
      .filter({ hasText: new RegExp('^' + value + '$') })
      .waitFor();
  };
  const actions = (member: 0 | 1, kind: string) =>
    events.filter((e) => e.member === member && e.request === 'POST /api/' + kind);
  let step = 'selecting an authorized date and time';
  try {
    const phone = await memberPage(0),
      desktop = await memberPage(1);
    ensure(
      await phone.locator('html').evaluate((el) => el.scrollWidth <= el.clientWidth),
      'OVERFLOW',
      'Horizontal scrolling required at 365 px',
    );
    step = 'booking the first room by keyboard';
    await phone.locator('#duration').focus();
    await phone.keyboard.press('Tab');
    ensure(
      await phone.locator('#submit').evaluate((el) => el === el.ownerDocument.activeElement),
      'TAB_ORDER',
      'Keyboard cannot reach the submit action',
    );
    await phone.route(
      run.base + '/api/book',
      async (route) => {
        await pause(125);
        await route.continue();
      },
      { times: 1 },
    );
    await phone.keyboard.press('Enter');
    await phone.keyboard.press('Enter');
    const id = await identity(phone);
    ensure(
      actions(0, 'book').length === 1,
      'DUPLICATE',
      'Repeated submit produced more than one request',
    );
    await phone.reload();
    ensure((await identity(phone)) === id, 'IDENTITY', 'Reload showed a different booking');
    await verify(0, id, 'booked', 1, 0);
    step = 'checking a second member conflict and adjacent alternative';
    await desktop.locator('#submit').click();
    await desktop.locator('#alternative:visible').waitFor();
    ensure(
      (await desktop.locator('[data-booking] button').count()) === 0,
      'OWNER',
      'Another member can see an owner control',
    );
    await desktop.locator('#alternative').click();
    ensure(
      (await desktop.locator('#start').inputValue()) === '12:00',
      'SUGGESTION',
      'No correct adjacent time presented',
    );
    await desktop.locator('#submit').click();
    const adjacent = await identity(desktop);
    await verify(1, adjacent, 'booked', 1, 0);
    step = 'checking a cancellation after the response was lost';
    let lostCancel = false;
    await phone.route(
      run.base + '/api/cancel',
      async (route) => {
        const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
        lostCancel =
          response.status() === 202 && response.headers()['x-room-instance'] === run.instance;
        await route.abort('failed');
      },
      { times: 1 },
    );
    await own(phone).locator('button').click();
    await phone.locator('#retry:visible:enabled').waitFor();
    ensure(lostCancel, 'REPLY', 'Expected a committed cancellation with a lost response');
    await verify(0, id, 'cancelling', 1, 0);
    const beforeCheck = events.length;
    await phone.locator('#retry').click();
    await phone.getByText('Cancellation pending', { exact: true }).waitFor();
    await balance(phone, '1 credit');
    ensure(
      events.slice(beforeCheck).find((e) => e.member === 0)?.request === 'GET /api/state' &&
        actions(0, 'cancel').length === 1,
      'BLIND_RETRY',
      'Client repeated a committed cancellation or skipped the original check',
    );
    const start = performance.now();
    await run.worker('drain');
    step = 'checking the visible cancellation and restored credit';
    await settled(phone, id);
    await balance(phone, '2 credits');
    const visibleRefundMs = Math.ceil(performance.now() - start);
    await verify(0, id, 'cancelled', 2, 1);
    await desktop.locator('#refresh').click();
    await settled(desktop, id);
    await balance(desktop, '1 credit');

    step = 'retaining and checking an offline submission on reconnection';
    // A successful booking and a reload may reset the form. Choose all inputs
    // for the new offline attempt before testing whether it preserves them.
    await phone.locator('#controls:enabled').waitFor();
    await phone.locator('#day').fill(day);
    await phone.locator('#room').selectOption('Willow');
    await phone.locator('#start').fill('13:30');
    const savedForm = await Promise.all(
      ['day', 'room', 'start', 'duration'].map((id) => phone.locator('#' + id).inputValue()),
    );
    ensure(
      savedForm[0] === day && savedForm[1] === 'Willow' && savedForm[2] === '13:30',
      'INPUT',
      'Could not choose the intended offline reservation',
    );
    await phone.context().setOffline(true);
    await phone.locator('#submit').click();
    await phone.locator('#retry:visible:enabled').waitFor();
    await verify(0, id, 'cancelled', 2, 1);
    const offline = actions(0, 'book').at(-1);
    ensure(
      actions(0, 'book').length === 2 && offline?.operation,
      'OFFLINE',
      'No distinct offline booking attempt observed',
    );
    const reconnect = events.length;
    await phone.context().setOffline(false);
    await phone.getByRole('button', { name: 'Send saved request' }).waitFor();
    ensure(
      events.slice(reconnect).find((e) => e.member === 0)?.request === 'GET /api/state' &&
        actions(0, 'book').length === 2,
      'BLIND_RETRY',
      'Reconnection must check the original and wait for a user action',
    );
    ensure(
      (
        await Promise.all(
          ['day', 'room', 'start', 'duration'].map((id) => phone.locator('#' + id).inputValue()),
        )
      ).every((value, index) => value === savedForm[index]),
      'LOST_INPUT',
      'Offline input was discarded',
    );
    step = 'rechecking before an explicit resend and reloading the booking';
    let lostBook = false;
    await phone.route(
      run.base + '/api/book',
      async (route) => {
        const response = await route.fetch({ maxRedirects: 0, timeout: 5000 });
        lostBook =
          response.status() === 201 && response.headers()['x-room-instance'] === run.instance;
        await route.abort('failed');
      },
      { times: 1 },
    );
    const resend = events.length;
    await phone.locator('#retry').click();
    await phone.getByRole('button', { name: 'Check original request' }).waitFor();
    const replay = actions(0, 'book');
    ensure(
      lostBook &&
        replay.length === 3 &&
        replay.at(-1)?.operation === offline.operation &&
        events.slice(resend).find((e) => e.member === 0)?.request === 'GET /api/state',
      'REPLAY',
      'Resend must check the original and preserve its exact request',
    );
    await phone.reload();
    const replacement = await identity(phone);
    await balance(phone, '1 credit');
    ensure(
      actions(0, 'book').length === 3 && replacement !== id,
      'DUPLICATE',
      'Reload resubmitted a committed booking',
    );
    await verify(0, replacement, 'booked', 1, 0);
    const current = await run.request(0, 'state');
    const stored = current.data.reservations.find((r: { id: string }) => r.id === replacement);
    ensure(
      stored?.start === day + 'T13:30:00.000Z' &&
        stored.end === day + 'T14:00:00.000Z' &&
        stored.room === 'Willow',
      'LOST_INPUT',
      'Persisted reservation differs from the saved request',
    );

    // Simulate the browser event explicitly. This does not exercise a mobile OS lifecycle.
    ensure(
      (await run.request(1, 'cancel', { id: adjacent })).status === 202,
      'CANCEL',
      'Could not request cancellation from another client',
    );
    await run.worker('drain');
    await balance(desktop, '1 credit');
    step = 'refreshing the member balance on return to the foreground';
    const resumed = events.length;
    await desktop
      .locator('html')
      .evaluate((el) => el.ownerDocument.dispatchEvent(new Event('visibilitychange')));
    await balance(desktop, '2 credits');
    ensure(
      events.slice(resumed).find((e) => e.member === 1)?.request === 'GET /api/state',
      'STALE',
      'Visibility event did not refresh member state',
    );
    await verify(1, adjacent, 'cancelled', 2, 1);
    await verify(0, replacement, 'booked', 1, 0);
    ensure(!overflow, 'UNCONFIRMED', 'Browser exceeded the 512-request observation limit');
    ensure(!mismatch, 'WRONG_INSTANCE', 'Browser received a reply from the wrong service instance');
    return {
      engine: 'chromium',
      version: browser.version(),
      widths: [365, 1040],
      identities: 2,
      physicalDevice: false,
      foreground: 'simulated-visibility-event',
      visibleRefundMs,
      events,
    };
  } catch (e) {
    if (overflow)
      throw new Fault('UNCONFIRMED', 'Browser exceeded the 512-request observation limit');
    if (e instanceof Fault) throw e;
    const message =
      e instanceof Error && e.name === 'TimeoutError'
        ? 'Observation timeout'
        : 'Unable to observe this interaction';
    throw new Fault('NOT_READY', message + ' while ' + step + '.');
  } finally {
    await browser.close();
  }
}
