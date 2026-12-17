# Verify a local HTTP or browser consumer

[中文](probes.zh-CN.md)

Use a trusted, disposable local application and sample data. The verifier runs real GET requests, executes page scripts and performs the reviewed interactions. Start the application separately. Use an explicit HTTP origin on `127.0.0.1` or `[::1]` with no trailing slash. Check that the selected environment and dataset really belong to this combination. Application code and local services may have external effects. This tool provides no network or OS isolation.

## Identify the delivered files

After your normal build, list the actual inputs, recipe and output files relative to your project root in `build.json`. For this example the server exposes its own script digest through the service header.

```json
{
  "label": "Search page",
  "summary": "Keep the selection on the second page",
  "configuration": "config.json",
  "components": [
    {
      "id": "page",
      "source": ["src/index.html"],
      "recipe": "build.mjs",
      "artifact": "out/index.html"
    },
    { "id": "script", "source": ["src/app.js"], "recipe": "build.mjs", "artifact": "out/app.js" },
    { "id": "app", "source": ["src/server.js"], "recipe": "build.mjs", "artifact": "out/server.js" }
  ]
}
```

Run `clinx capture --root "$ROOT" --file build.json --json`. Save the returned candidate in a new private file outside the project. Review it before [submitting the delivery](work.md). Capture reads and rechecks the listed files. It runs no build and cannot discover omitted dependencies or prove a running process loaded the result.

For a [linked build](delivery.md), use `clinx capture --root . --link api=../service --file build.json --json`. Repeat `--link name=DIR` as needed. In the build file use `@api/file` for the service and capture a source from each directory. Source identity distinguishes the linked role from a literal single-project subdirectory with the same spelling. The candidate can be reproduced in another location. Only the subsequent probes check actual consumption.

## Check the second page

Suppose a service and page have both been delivered. The API check needs exactly one row on page two, its value and the total count. When the user clicks Next, the browser must request page two with the selected city, receive the expected row and total, and show the correct row. Save the plan outside the application. Replace the example work, revision, candidate and window with the current values from `clinx show search --json`. Update the port, component IDs, selectors and expectations for your application.

```json
{
  "work": "search",
  "rev": 1,
  "window": 1,
  "candidate": "0000000000000000000000000000000000000000000000000000000000000000",
  "combination": "local",
  "base": "http://127.0.0.1:4173",
  "bindings": [
    { "kind": "asset", "id": "page", "path": "/" },
    { "kind": "asset", "id": "script", "path": "/app.js" },
    {
      "kind": "service",
      "id": "app",
      "path": "/rows",
      "header": "X-Build",
      "instance": "X-Instance"
    }
  ],
  "tests": [
    {
      "kind": "http",
      "check": "query",
      "path": "/rows?city=north&page=2",
      "status": 200,
      "assertions": [
        { "field": ["rows"], "length": 1 },
        { "field": ["rows", 0], "is": "North" },
        { "field": ["total"], "is": 2 }
      ]
    },
    {
      "kind": "browser",
      "check": "page",
      "path": "/",
      "steps": [
        { "action": "select", "selector": "#city", "value": "north" },
        { "action": "wait", "selector": "[data-ready='north']" },
        { "action": "click", "selector": "#next" },
        { "action": "wait", "selector": "[data-page='2']" }
      ],
      "expectedRequest": "/rows?city=north&page=2",
      "responseAssertions": [
        { "field": ["rows"], "length": 1 },
        { "field": ["rows", 0], "is": "North" },
        { "field": ["total"], "is": 2 }
      ],
      "assertions": [{ "selector": "output", "values": ["North"] }]
    }
  ]
}
```

```sh
clinx probe --file plan.json --json
clinx probe --file plan.json --approve "$DIGEST" --request second-page-1 --json
clinx show search
```

Set `CLINX_BROWSER_EXECUTABLE` to a trusted absolute Chromium executable for both commands, or use the Chromium executable expected by the installed Playwright package. No browser is needed for HTTP-only tests. A preview reads the plan, work state and browser executable without launching it or contacting the test origin. Review the executable path, SHA-256, application bindings and operations before using the digest. The digest binds the viewer, plan, expected work sequence, candidate components and selected browser entry point. It does not pin browser libraries, platform settings or the application's external dependencies.

## Find the first difference

An unchanged selection can hide a missing parameter. In this example, wait for the second page to finish even if it contains the wrong city. A wait that requires the right result can turn a useful failure into a timeout.

Open the work and expand **浏览器对照**, or read `clinx show search`. With `expectedRequest` the existing approved run adds `items[].consumer`. Eligible results can expose `result.cells[].inspection` for a single event. It does not issue extra service calls. Use the event number and observation time to locate the evidence.

| What you see                                                   | What to check first                                                                                              |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| A component differs or was never confirmed                     | Verify the preview route, loaded asset and running instance. This observation cannot validate this build.        |
| The final selection still matches but the request lacks `city` | Follow the last interaction into the query builder. The successful direct query used the planned parameters.     |
| The expected request was sent but `total` is a string          | Compare the browser response and the direct API contract. A correct displayed count can conceal the type change. |
| Checked fields match but visible text differs                  | Inspect state updates, response ordering and rendering. Unchecked fields and causation remain open.              |
| Several requests shared the path in the final step             | Isolate one operation. The result stays unknown even if one response matches.                                    |

The last `select` compares its selected value with one visible, single-choice native control at the same selector at the end. A changed or unavailable control is context only. Add a declared assertion on the required result. A request must match exactly, including encoding and order. When it differs, up to eight missing and eight changed planned names are shown. Unusual names may appear as numbered positions. Unplanned names are counted only. Repeated values are compared in order. A different query cannot validate the planned response.

Only `inspection.direct` is a usable comparison. It requires a unique direct HTTP check in the same batch with the same combination, expected URL, ordered JSON assertions and a planned status of 200. The paired observation must remain applicable and consistent with its own cell. `consumer.direct` alone identifies a planned peer. A direct client may use different headers or session state. A comparison cannot establish who caused a failure. Incomplete or conflicting results omit the hint. Old evidence never validates a new window.

For a highlighted unresolved browser check, choose **查看排查说明**. Inspect the selected event, version, goal conditions, restrictions and differences before copying the read-only note into your conversation. It does not send anything or grant permission. Check your wording for private data. A new run can make a copied note stale.

If the browser misses the intended request or sends different parameters **and** the paired direct check fails, `trace-both` highlights both findings. Both must be failing, non-exploratory checks. A different browser request leaves the expected browser response unverified. Reproduce each path and retest both after a change. This grants no additional write access.

The connection also records the requests before the main click in `visit`, for example `{"initial":"/lines?page=1","selection":"/lines?area=west&page=1"}`. A null `selection` means no service request during selection. The reviewed page must issue these exact GETs once each. A different query on the main click can still reveal a lost filter on the same service route. The selected option must remain selected through the final observation. A confirmed change can give `trace-selection`. A missing control is inconclusive. Plans without `visit` do not enforce this request sequence or require selection retention.

For a local result button, use [the two-project connection](delivery.md) to record both paths. The browser test retains its original `steps`, `expectedRequest`, `responseAssertions` and visible list assertions. Its optional `outcome` might be `{"button":{"selector":"#view","label":"View Harbor"},"selector":"#detail","values":["N07"]}`. The primary operation must be a reviewed click, optionally following a reviewed selection. The result button must be distinct.

The browser checks the earlier request before clicking the result in the **same page**. Any new request in this local phase is blocked. The selected text must be newly visible or changed, ordered and stable within a bounded observation of about 2.5 seconds. Longer delays and later changes require separate coverage. The consumer trace records `outcome` as `matched`, `different`, `skipped` when the earlier step did not qualify, or `unknown` when the result could not be confirmed. A verified mismatch can give `trace-outcome`. Keep actual identifiers out of shared traces. Compare the final result with the intended record independently.

For a selectable list with a separate detail request, check which record a user opens. A separate browser test can repeat the filter and navigation, click the intended row, and assert its stable identifier in the detail view. Keep the original request check on the navigation action. A correct list does not guarantee the right selection, and a correct selection cannot rule out extra rows.

## Interpret the observations

- Bind every candidate component exactly once. An asset uses exact path and query, and its SHA-256 must match before, during and after consumption. An HTTP request can establish its own response bytes. Additional client assets need a paired browser test in that invocation. The observation names that companion check.
- Use a stable HTTP 200 baseline for each service path. Supply distinct artifact and instance header names. Each response on that path, including query variations, must report the expected artifact SHA-256 and the same running instance. Separate components on one service can report separate artifact headers. The service must measure what it actually loaded. A hard-coded response header or an untrusted proxy cannot establish the runtime identity.
- HTTP compares the status and explicit JSON scalar or array length assertions. Use numbers for array indices, strings for object fields and an empty field path for the root. A successful response needs an assertion. A negative test can assert an error status alone.
- To require a complete page, use `{"field":["rows"],"length":1}` for the size of this response and check each expected row by index and stable identity. Check the service's reported total separately. Use either `length` (a nonnegative integer up to 4,294,967,295) or `is` per assertion. Only an actual array matches a length, including zero. The diagnosis reports longer or shorter without recording the unexpected rows. A prefix check alone permits extra rows. A size alone permits substitutions. For variable sizes use an application-specific test.
- Browser checks use a fresh Chromium context. Specify one bound document and visible DOM assertions. Steps support `click`, `press` with `key`, `select` or `fill` with `value`, and `wait` for a visible selector. Wait for an application-specific settled state. Each assertion compares the ordered list of visible trimmed inner texts, or attribute values when `attribute` is supplied. An empty list checks absence. Include at least one positive match.
- The site picker creates paths with one to five named actions. Use `{"action":"button","name":"Ride"}` for a press. A final `{"action":"expand","name":"Record"}` opens one native disclosure. The first asset must bind the entry, with only static assets after it. A fresh offline browser receives the verified local files. Controls must still be unique. Do not mix these paths with selector steps, attribute checks, `expectedRequest` or `responseAssertions`. There is no application-specific wait.
- Button-only paths check one to eight visible text positions, each with one to twelve ordered short values. A path ending with expansion checks only one to eight record fields, such as `{"selector":"pre#entry","field":["route","id"],"valueType":"number","values":["8"]}`. The expected value is encoded as text and the JSON type is checked separately. Give each position its own selector and field path. Use one to four object keys, no array indices. The id and each key start with an ASCII letter and contain up to 40 ASCII letters, digits, `_` or `-`. Use a plain JSON object up to 16,384 characters per block. Duplicate keys, non-canonical or unsafe integers, fractions and excessive nesting or complexity can make the entire record unavailable. See [record selection](delivery.md#verify-the-opened-record).
- To require a service call, set `expectedRequest` to the exact path and query. It must be a successful fetch or XHR initiated in the last interaction within `steps`, before any optional `outcome`, or during navigation if there is no action. An earlier preload cannot satisfy that check. This establishes observed timing. A background task can still be the cause.
- Add `responseAssertions` to check the JSON returned to Chromium for `expectedRequest`. Use 1–50 assertions with the same field paths and comparisons as HTTP. Exactly one fetch or XHR must match during the selected step. The probe checks the completed browser response against the relayed bytes and reads the JSON from that response. A separate HTTP check or a correct visible row cannot substitute. This verifies the response and the DOM independently. It cannot prove how the page computed the displayed values.
- Invalid UTF-8 JSON, missing fields and unequal values fail the browser check when consumption is confirmed. Multiple matches, partial responses, timeouts and unreadable bodies leave it unknown. HTTP, browser JSON and visible DOM diagnostics omit sample values. The first browser JSON difference can identify the assertion, reviewed field and expected and observed types.
- The browser relay allows only bound, same-origin main-frame GETs, blocks redirects and WebSockets and disables service workers. Script resources must have a matching document script element. Multi-page flows, dynamic module graphs, writes, cross-origin resources and asynchronous background traffic may be unsupported or inconclusive. Use another observer for source analysis, devices or final database state.
- `timeoutMs` defaults to 10 seconds per operation. The overall run has a five-minute interruption signal. Responses over 4 MiB cannot qualify. Each browser test allows up to 128 requests and 16 MiB of accepted response data. Playwright can buffer data during collection. These observation limits do not cap process memory. Use synthetic inputs and non-sensitive names. The plan and its preview contain your full test inputs.

A confirmed mismatch produces a failure. Missing consumption, changed instances, wrong builds and incomplete checks remain unknown. A wrong build retains its observed digest for investigation. Check `items`, `result.cells`, `result.ready` and `result.accepted` separately. An approved run exits successfully only if `applicable` is true (all requested checks, including exploratory ones, passed and still apply) and the work is ready for review. A successful probe never signs acceptance. After feedback, verify the affected check again and review the new evidence before submitting a separate `close` decision. Conflicting observations may require a fresh window.

A reservation precedes dispatch. After interruption, inspect the original request, running services and external effects. When `show` reports a pending operation, the verifier or owner must confirm it stopped before applying a `reconcile` command with the original operation ID and the investigation reason. This starts a new window. Preview again and use a new request ID. No automatic replay occurs.

After building, run `node --test test/probe-consumption.test.mjs test/probe-browser-json.test.mjs test/consumer-ui.test.mjs`. Set `CLINX_BROWSER_EXECUTABLE` to enable actual browser cases. These controlled local tests do not measure production reliability.
