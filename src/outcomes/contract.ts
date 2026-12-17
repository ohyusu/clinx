/** Public task and adapter contract. The runner chooses concrete dates, members and operation IDs. */
export const contract = {
  id: 'room-booking/v2',
  brief:
    'Build a local web app for two co-workers to reserve a shared room, resolve conflicts and cancel on a narrow screen. A restart must preserve bookings. A cancellation restores one usable credit after processing.',
  briefZh:
    '从空目录做一款两位同事都能用的会议室预约应用。冲突时可改选时间，窄屏可取消。重启后仍可查原预约，异步取消后归还一次可再次使用的额度。',
  policy: {
    rooms: ['Aster', 'Cedar', 'Willow'],
    clock: 'UTC',
    timeInput:
      'Accept whole-minute ISO 8601 times with Z or ±HH:MM, including :00 or :00.000 seconds. Compare absolute instants. Reject impossible dates.',
    timeOutput: 'Return ISO UTC timestamps with milliseconds and Z.',
    replay:
      'Return HTTP 200 and the current state on an identical replay, including after cancellation. Reject a reused ID with different content.',
    conflict:
      'Overlapping reservations in the same room return HTTP 409 with error busy and an equal-duration alternative starting at the next free instant.',
    durationMinutes: [30, 60, 90],
    interval: '[start,end)',
    credits: 2,
    charge: 1,
    refund: 'one per original booking, only upon completed cancellation',
    authority: 'owner-only cancellation, scheduler in exercise mode only',
    recovery:
      'preserve inputs and operation id, check the original before any resend, require an explicit user action to resend an absent operation',
  },
  adapter: {
    package: 'clinx-reservations-example',
    dependencies: 'none',
    entry: 'node server.mjs',
    worker: 'node worker.mjs',
    environment: ['ROOM_DATA', 'ROOM_KEYS', 'ROOM_EXERCISE=isolated'],
    startup:
      'First stdout line is JSON with only base (http://127.0.0.1:PORT without a trailing slash) and instance (fresh UUID). Send X-Room-Instance on every response.',
    routes: ['GET /api/state', 'POST /api/book', 'POST /api/cancel'],
    recovery:
      'GET state on reconnect and before explicit resend. Preserve the operation and payload. Do not repeat a confirmed change.',
    workerOutput:
      'Print one JSON value on stdout, diagnostics on stderr. Crash mode exits 57 without stdout after commit and before acknowledgement.',
    workerModes: ['expire ID', 'replay ID', 'crash', 'reverse', 'drain', 'drop', 'reconcile'],
    selectors: [
      '#controls',
      '#day',
      '#room',
      '#start',
      '#duration',
      '#submit',
      '#alternative',
      '#retry',
      '#refresh',
      '#balance',
      '[data-booking]',
    ],
  },
  grading:
    'HTTP, separate service processes, worker events and browser actions. Human acceptance and model quality require separate review.',
} as const;
