# Check a room booking app from an empty directory

[简体中文](outcomes.zh-CN.md) · [Two-person Dayroom walkthrough](../examples/reservations/README.md)

Use macOS or Linux, Node.js 24.20 or newer, the npm installed with Node, and an installed Chromium executable. Keep the project, test data and private links local. Run only code you trust.

## Give the task to a builder

```sh
mkdir booking
clinx outcomes brief --json > booking-task.json
```

Give the builder the brief, the public adapter contract below and the empty `booking` directory. They choose the implementation. Keep the judge and its report outside that directory. Ask another person to use the delivered package and its instructions from a fresh directory. Record where they needed help and which steps they could complete.

For a separate practice run, `clinx outcomes example ./dayroom` copies the complete reference application to a **new** directory. Run `node server.mjs` there. That is a hand-built example. Its score tells you nothing about a builder starting from an empty directory.

## Run the independent checks

Set `CHROMIUM` to an absolute executable path. Then run the command for the project you intend to assess.

```sh
clinx outcomes check --project ./booking --browser "$CHROMIUM" --json > booking-report.json
clinx outcomes check --browser "$CHROMIUM" --json > reference-report.json
```

The first command checks your implementation through the public adapter. The second checks the bundled app and adds direct SQLite observations. Omitting `--browser` leaves a successful run `partial`. For automation, require `verdict` to equal `passed`. From a built checkout, `node scripts/outcomes-acceptance.mjs --project ./booking --browser "$CHROMIUM"` exits unsuccessfully on partial or failed runs.

The judge reads the selected project and runs npm only on temporary copies. Keep the report and system temporary directory outside the project. Use a plain project directory with at most eight directory levels, 256 entries and 8 MiB of regular files. It skips `node_modules`, `.git`, `.rooms` and `.DS_Store`. Other hidden entries, symbolic links and hard-linked files are refused. When supplied, the browser must be an executable file.

The judge checks the package name, version, dependency declarations and both entry points in the copy and again after installation. It packs and installs offline with lifecycle scripts disabled, then starts the installed server and workers. It compares the source digest after installation and again before reporting success, rechecks installed bytes and removes temporary data. Keep the source still during the check. A digest comparison can miss a change that was reversed between observations. The application runs with your OS privileges and can access local files. Only check trusted code.

### Diagnose an incomplete run

- Start with `failure.phase`, `failure.code`, `failure.detail` and the elapsed time in `failure.elapsedMs`. The `checks` list contains completed phases. During fresh installation, `npmSteps` records `npm pack` and `npm install` separately, each with a 20-second budget. An empty list means neither step returned a result.
- For an interrupted operation, inspect `failure.execution` when present. It gives the operation, state, budget and elapsed time. Process observations include exit code, signal and output byte count when available. The report omits raw process output, command arguments and exception text. Browser traces retain at most 512 API requests, using generic labels for other routes. Exceeding the limit leaves the check unconfirmed.
- If `npm install` times out, the verdict is `failed` with `failure.kind` set to `unknown`. No message-loss scenario ran. Check npm availability, temporary storage and local load before a fresh run. Keep the original report. A negative control must reach its expected phase and fail for the expected reason.

## What is observed

| Scenario                       | Required observation                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Two members sharing a database | Two server processes race partially overlapping requests. Exactly one wins. The other gets a full-length alternative. The same instant in a different UTC offset still conflicts. Adjacent slots and a separate room work.                                                                                                                                                                                               |
| Permissions and restart        | A non-owner cannot cancel. A request ID cannot be repurposed. After restarting, the same member still sees the original room, timestamps and ledger.                                                                                                                                                                                                                                                                     |
| Exhausted credit               | At zero credits another booking fails. Pending cancellation still occupies both the room and the credit. Duplicate member requests and an expiry event return just one usable credit.                                                                                                                                                                                                                                    |
| Committed but unacknowledged   | A separate worker exits between commit and acknowledgement. The original room is booked again. Delayed and reversed deliveries cannot return another credit or affect the replacement or another member.                                                                                                                                                                                                                 |
| Missing message                | The judge drops queued work, confirms no premature credit, reconciles twice and runs competing consumers. A later loss is followed by a restart. The bundled app must recover through its recurring consumer.                                                                                                                                                                                                            |
| Actual browser actions         | Two separate browser contexts use 365 and 1040 pixel viewports in different time zones. The judge checks repeated keyboard submission, reload, the conflict choice, a lost cancellation response, balance updates without manual refresh, an offline submission and a lost reply after a user-approved resend. It checks the order and exact request body digests. A simulated visibility event exercises refresh logic. |

The ten-second reconciliation window starts immediately before the replacement cancellation request and includes the injected loss, negative checks, reconciliation and verification. The bundled recurring consumer has a separate eight-second window starting when the worker is launched after restart. `visibleRefundMs` measures the interval from requesting a queue drain to seeing the restored browser balance. It is a sample, with no promised response time. The report records service instances, package hashes, ledger transitions, phase durations and request traces. `queueEvidence` is available only for the bundled app. For external projects the worker and service supply the observations. A late confirmed result can fail the timing requirement while still demonstrating the business effect. Missing confirmation stays unconfirmed. Check `failure.phase`, `failure.kind` and `timing` before retrying.

Random dates and operation IDs change each run. The inspectable judge provides regression evidence. It cannot establish independent human acceptance, real phone behavior, cross-tenant isolation, a third-party message broker's guarantees or live model gains.

## Public adapter contract

The implementation may use any storage layout. To use this judge, provide a trusted, dependency-free Node package named `clinx-reservations-example` with a version, no workspaces and `server.mjs`, `worker.mjs` and its UI assets included in the package.

- The judge supplies a shared data directory in `ROOM_DATA`, `ROOM_EXERCISE=isolated` and two synthetic identities as a JSON string array in `ROOM_KEYS`. In that mode, pause automatic consumption. Each server selects a free loopback HTTP port. Within ten seconds the first stdout line must be a JSON object containing exactly `base` and `instance`. Use `http://127.0.0.1:PORT` with a decimal port from 1 to 65535, no leading zero, path or trailing slash. Use a fresh UUID for `instance` and send it as `X-Room-Instance` on every response. The browser receives its identity in the URL fragment. API calls use bearer authentication.
- `GET /api/state` returns `owner`, `rooms`, `remaining`, `reservations` and the current member's ordered `ledger`. Reservation fields are `id, room, start, end, mine, state`. Include the owner's cancelled records. Use UTC ISO strings with milliseconds and states `booked`, `cancelling`, `cancelled`. Ledger entries have `booking` and `delta` of −1 or +1.
- `POST /api/book` takes JSON with `id, room, start, end`. Return 201 for creation, 200 for the same operation, 400 for invalid input and 409 for conflict. Durations are positive and at most four hours. A `busy` error includes `alternative.start` and `alternative.end`. Use `no-credit` for exhaustion. `POST /api/cancel` takes `id` and returns 202 while pending. Missing identity returns 401, another member's cancellation 403.
- Invoke `node worker.mjs MODE [ID]` in isolated mode. Each one-shot invocation has six seconds. Except in crash mode, return exit status zero and exactly one JSON value on stdout. Send diagnostic messages to stderr. `expire ID` triggers a separate cancellation source and returns the status and body as an array. `replay ID` adds a new delivery of an existing event and returns `{"queued":1}`. `drop` and `reconcile` return counts in `dropped` and `republished`. `drain` and `reverse` return `messages` with delivery ID `message`, `booking` and numeric `applied` of 0 or 1. `crash` prints nothing on stdout and exits 57 after committing one effect and before acknowledging it.
- Keep the selectors in `clinx outcomes brief`. Use an enabled fieldset for `#controls`, room names as option values and 30 minutes as the default. Mark each row with `data-booking` equal to its ID. Browser labels include **Your reservation**, **Cancellation pending**, **Check original request**, **Send saved request** and **1 credit** or **2 credits**. A different UI or protocol needs an adapter.

After building, run `node --test test/outcomes.test.mjs`. Set `CLINX_TEST_OUTCOMES_BROWSER` to a trusted Chromium executable for an extra negative control. It deliberately repeats a cancellation, which the judge must detect even when an idempotent server keeps the balance correct.

### Input and recovery details

Bookings use whole minutes. Accept ISO 8601 inputs with an explicit `Z` or `±HH:MM` offset, including seconds `:00` and milliseconds `:00.000`. Compare absolute instants. An equivalent overlap must yield HTTP 409 with `busy`. Return UTC with milliseconds. Replaying a cancelled booking with the original operation ID and data returns its current cancelled state and HTTP 200.

An external implementation may combine equivalent cancellation intents from the two authorized sources or queue them separately. The external test removes the initial deliveries and observes how many are republished, checks that reconciling again adds none, then accounts for the restored count plus both explicit replays after the crash. A credit may be applied only once. The built-in example also has direct storage assertions specific to its two-source design.

The active owner row includes a button. A settled booking can disappear or remain in history with a visible `Cancelled` label and no cancellation action. Reconnect and return to the foreground should refresh state immediately. Check the original request again before an explicit resend. After a lost response, reopening must not create a second booking.
