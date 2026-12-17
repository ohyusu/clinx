# Review and run a local delivery

[简体中文](delivery.zh-CN.md)

A teammate wants the filter to show two rows and keep a saved choice. The local work item already defines `rows` as required and `kept` as protected, both automated in combination `local`. The delivery plan connects the work to one checkout, a chosen editor, a build and repeatable observations. It cannot approve its own result.

Use an open personal work item assigned to `self` with finish `change`, `preview` or `improvement`. A recognized read-only restriction in the title, request or limits stops delegation. Check the exact scope since text rules can miss or misinterpret instructions. Separate-verifier work and team work require a different reviewer and execution path. Check the project, working tree, program paths, account, cost and data that the configured host can send. Use a dedicated checkout with trusted inputs and a disposable local service. Keep the plan and private state outside it.

## Build checks from two live interactions

A filtered list of routes shows another district after paging. If the page and service come from separate projects and use editable files directly, build a profile from the actual interactions. The first visit can supply selectors, component bindings and probes. For compiled artifacts, other interactions, multiple services or devices, use the explicit plan below.

Run the application yourself in a trusted isolated environment. Use synthetic, repeatable data only. Do not use pages or endpoints containing personal data, credentials or other secrets. Page scripts, selections and clicks make real requests. GET can have side effects. Queries, responses and visible text will be shown. Limited filtering cannot guarantee redaction. Use dedicated projects that you are allowed to read and edit.

```sh
clinx serve --root "$CLIENT" --root "$SERVICE" --connect-site http://127.0.0.1:7100/ \
  --check-api /lines --reference-site http://127.0.0.1:7200/ \
  --browser "$CHROMIUM" --host codex --executable "$HOST_PROGRAM" \
  --save-profile "$PROFILE"
```

- Substitute your local addresses. `--check-api` selects one same-origin GET path without a query. The entry is a directory or HTML page on a literal loopback IP with an explicit port. An optional reference at another origin must use the same entry path, API path and controls. Omit `--reference-site` and supply corrections directly if no reliable reference exists. Static site connection does not implicitly permit API calls.
- Match the live page and its static assets uniquely to files under an authorized directory. Each service response must have an `X-Build` header with the lowercase SHA-256 hex digest of the actual service file in another project, and `X-Instance` identifying the same running instance. Both headers are required on a reference too. Identical copies can make this ambiguous. These declarations must be trusted and cannot prove which other modules were loaded. For generated services, use explicit build and probe settings.
- Specify trusted absolute browser and editor program paths. The fixed client configuration defaults to `package.json`. Use `--site-config` to change it. See the next section for command hosts and `--editor`. An optional `--save-profile` must name a new file outside all projects and the state directory.
- Use uniquely identifiable native single-select and button controls. Initial load and the first click must each request the API once. Selecting an option may request it once more. Connection permits only single-hop same-origin GETs with supported local static assets. Duplicate requests, redirects, conflicting origins or changing versions stop the operation. Authenticated sessions, cross-origin requests, polling and more than one additional local result click per path are unsupported.

1. Describe the issue and click **核对页面与接口**. Opening the workbench alone makes no request to the app. This first visit locates the loaded projects, versions, options and buttons.
2. Choose one filter value and button, then click **试用两种操作**. Two fresh visits exercise selecting then clicking, and clicking with the initial selection. If configured, the same two visits run on the reference site. A different dataset or permission scope can make a reference inappropriate.
3. Check each expected request, JSON response and visible result. A filtered request might be `/lines?area=west&page=2` and a default request `/lines?page=2`. They must differ. Without a reference, correct missing parameters, wrong records and corresponding text yourself. Keeping a correct current sample for regression requires explicit confirmation. Do not approve the defect as the expected result.
4. If opening the right record matters, expand **继续核对点开后的结果**. Pick the button on each resulting page. Use only local, repeatable viewing actions that make no requests. **试用点开操作** repeats both paths from scratch on the current site and any reference. On each path the earlier operation, response, visible results, versions and controls must still match before the extra click. Pick one newly visible or changed result per path. Check both expectations separately, correcting any incorrect values. Keep the default path as a guard. If this trial fails, review what happened and start again. A shorter path cannot replace a completed result trial.
5. Select visible checks and an upper bound on writable files before **确认接入**. The profile contains target addresses, programs, directories, operations, expected requests, selected text and JSON assertions. It omits the reference address. Connecting grants no edits. [Reproduce before editing](#reproduce-before-editing). If applying a selection needs clarification, confirm whether the two shown paths cover this task. Cancel and review suggestions if another rule is needed. Direct delivery retains the full configured write list.
6. Reopen with the same `--root` directories and `--delivery-profile "$PROFILE"`. The reference can be offline. Replay checks the loaded versions and controls before each reviewed action. It checks the initial and selection requests against the recorded paths and confirms the selected option is still in place at the end. Review changed components or buttons again. After a lost reply or interruption check for side effects and a saved profile before proceeding. The workbench does not automatically repeat the operations.

Each path generates a direct request using expected parameters and a browser replay. Checks cover declared JSON fields, types, ordering and array lengths, including extra records hidden by the page. Undeclared object members fall outside the checks. Use small objects or arrays up to 32 KiB with at most 50 value and length assertions per path. Duplicate keys, lost numeric precision, empty objects and suspected sensitive fields are ineligible. For two items called "Harbor", check an identifier such as N07 in the filtered list and S12 in the default list. The optional result click extends the two browser checks in place. Each visit checks the list request and response, visible results and loaded versions before opening the record in that same page. Only the four original checks are counted. A mismatch in the list prevents the extra click. A verified result mismatch can suggest the sole page component if the paired direct check and the default path pass. A request initiator alone cannot locate an unrelated local click handler on a page with multiple assets. See [browser checks](probes.md#find-the-first-difference). Automatic checks cannot replace independent review.

## Connect a running site

You know the local URL but have two checkouts with the same directory name. Both contain the same HTML. A different script or stylesheet can distinguish them. Start your existing trusted static server separately. Use synthetic data and dedicated local directories. Set `FIRST` and `SECOND` to the authorized candidate roots, `CHROMIUM` and `HOST_PROGRAM` to trusted absolute executable paths, and `PROFILE` to a new file outside every root and the workspace state.

```sh
clinx serve --root "$FIRST" --root "$SECOND" --connect-site http://127.0.0.1:7100/ \
  --browser "$CHROMIUM" --host codex --executable "$HOST_PROGRAM" --save-profile "$PROFILE"
```

- Specify one to twelve non-overlapping roots. Select `--host claude` for Claude Code, or `--host command` for a trusted program that reads the JSON prompt on stdin. Only `command` accepts `--editor FILE` for a fixed script relative to the matched root. Review the actual script in each possible checkout. The fixed configuration defaults to `package.json`. Override it with `--site-config FILE` relative to the matched root. Both files must already exist if selected. The web form cannot change the site, program, configuration or save path.
- Startup and **查看建议** make no requests to the site. Enter “Change the homepage title to Spring, keep the footer Stable.” Choose **核对站点来源** only when ready to run the selected browser and page scripts. The fresh context has no user session. A relay supplies the requested entry and supported same-origin static assets using bounded GETs. These requests can have effects. Inspect the matched root, path and file digests. Equal bytes describe one sample of the loaded files. They cannot establish where the server was started or which program produced those bytes. Multiple complete matches require a narrower selection.
- Check the two visible controls, expected text and writable subset. Initially only the page is selected. Scripts and stylesheets can be included explicitly. If offered, the checkbox allows the selected target to vary with later requests for that named control. The observed protection stays fixed. **确认接入** rechecks the files and site, then enables one profile in this server. Each observation replaces the previous proposal and expires after ten minutes. Cancelling before confirmation does not save a profile. An interrupted confirmation can still succeed. Refresh to check before trying again.
- Without `--save-profile` this binding ends with the process. If supplied, the file is created exclusively on confirmation. Reopen it using the same roots and `--delivery-profile "$PROFILE"` in place of the connection options. Keep the file private. It contains program paths, the site URL and check text. Do not supply the two modes together.
- Review the delivery separately. **保存并授权本次交付** permits an additional browser visit before editing. A connected profile rechecks the actual loaded paths and bytes against the current checkout, including when reopened from disk. A new work item also requires the selected controls and protected text still to be present. A mismatch here stops before the first save or edit. The site may still change afterwards. Inspect the actual consumer checks after delivery. This extra preflight applies to profiles from this connection flow. It does not make a standalone plan or a manually configured profile a live observation.

### Keep a button interaction working

Suppose the title should change, the footer should stay the same, and opening tomorrow's agenda must still show the right activities in order.

1. On a trusted, isolated local test page, review the title and footer. Expand **试用页面按钮，保护操作结果**. Choose a unique, visible native button outside forms, such as **查看详情**, then choose **试按此按钮**. Every trial opens a fresh page and clicks the entire sequence from the start. Page scripts and initial GETs can have effects. Use only operations safe to repeat. Cancellation cannot undo them.
2. Review the resulting text. Choose the heading and the full ordered list, then **加入验证**. You can continue to another button, **重新开始** to try a separate path, **更新验证** to revise a selection or remove a saved path. Save intermediate results as separate paths. Only the selected results at the end of each saved path are checked. A changed trial needs review. If a reply is lost, inspect the page before cancelling and observing again. Clinx does not retry it automatically.
3. Confirm the connection, then review each sequence and expected result before approving delivery separately. Before saving new work Clinx looks for each first button without clicking. After editing it replays the saved paths on the verified version. A different visible value or order fails the check. A missing button, an unreadable group or an extra request during a click leaves the result unconfirmed. Neither outcome qualifies for acceptance. Even a match still needs review.
4. Reopening a saved profile preserves these expectations for later work. To report a problem on matching work, use **带入已核对的按钮步骤** when available. Check the steps, add what happened before and after, and review the feedback before submitting it.

Each ten-minute observation allows up to 32 trials. Save up to six paths with one to five presses each and one to eight result positions per path. A position can hold up to 12 ordered short values. The picker filters some sensitive text and consequential names. It cannot establish that an action is safe. This check samples the page briefly after each click and covers immediate local updates only. Use an explicit plan for delayed results, form input, navigation or service calls.

### Fix a result that is already wrong

If **查看详情** shows the wrong activity, start with that operation. Protect one visible position on the initial page or add a different path with results to preserve. Try the button and choose **纠正这个结果** on the faulty row. For a group, choose which value is wrong, then enter the replacement under **正确文字**. For example, change the third activity from “Reading” to “Exhibition”. Use a different short text of up to 80 characters and three lines. Some characters, sensitive patterns and runs of four digits are filtered. Leave the other selected values and their order intact. Unselected positions do not become assertions. Choose **加入验证** and check the observed value, replacement and remaining expectations before connecting.

The corrected path is a required check. You do not need a change to the initial page. Only one corrected value is supported per profile. The original observation describes the fault and never counts as a new result. The initial guard, every other selected path and the full ordered group still matter. A profile saved for a correction also records the original file fingerprint. Before a first edit with no delivered candidate, Clinx checks these files again without repeating the button presses. If the files have changed, reopen site setup and review the current result. Even identical files can behave differently. Only the post-edit replay checks the new result. To change the number of rows, fix multiple values or check requests, use an explicit plan.

### Verify the opened record

Suppose **Ride** shows the right caption but opening **Record** reveals `{"id":9,"route":{"id":7}}`. You need route 8. Use a trusted local page with synthetic data, including the contents of closed sections.

1. Try **Ride**, select the caption you want to preserve and choose **加入验证**. Then pick **Record** under **要展开的详情** and choose **展开此详情**. If the request names a control, you may see a shortcut. You must still choose it. Each trial replays the whole path from a fresh page, including earlier presses and initial requests. Only try actions safe to repeat.
2. On the integer `route.id` choose **纠正这个结果**, enter `8` under **正确文字**, and choose **加入验证**. Check the field path, type, old and new values, and the separate caption check. The second path checks only the record. With one corrected path and a separate protected path, initial text can be left blank unless the form requires a requested guard. Keep any initial text you actually need.
3. Confirm the connection, review and approve separately. The first control is checked without activating it before work starts. A different number or the string `"8"` fails the replay. A missing field or unreadable record leaves it unconfirmed. Review even a match. Use **带入已核对的详情步骤** when available to start feedback.

Expansion is the last of up to five actions and can also be the only one. The picker supports a unique, visible native `summary` on a closed, top-level `details` with a visible, uniquely identified plain-text `pre` inside once opened. Up to 32 eligible fields are offered. Select up to eight. Fields can hold a short one-line string, an integer from −999 to 999 or a boolean. A null can only be protected. Corrections keep the type. Sensitive-looking content is filtered, but the filter cannot recognize every private value. Use a [full probe](probes.md) to check requests or service responses separately.

### Scope of site matching

Use a canonical plain HTTP URL with an explicit non-default port on `127.0.0.1` or `[::1]`, no query or fragment. Directory entries map to `index.html`. An explicit HTML file also works. Static paths use simple ASCII names. A common prefix such as `public/` may sit below the project root. The visit checks up to 32 files, 4 MiB each and 16 MiB per read pass. It offers up to 64 identifiable short visible labels. An observed label can span up to three lines. The picker shows a line break as `↵` and keeps the actual text for comparisons. Enter the requested replacement on one line. When a tag repeats, choose the exact control by its own unique ID or a region containing just one such tag, for example `section#north h2` or `footer a`. A link only identifies the link text. A region with several indistinguishable controls needs an explicit plan. No position or guessed order is used. A single browser visit has a limited observation period. It cannot establish later behavior, login state or parity with production. Avoid sensitive pages. Unsupported requests, missing resources, mixed versions and incomplete matches stop the connection. Use an explicit plan for custom routes, generated assets, APIs or other interactions.

## From a work item to a verified local change

The browser can use a profile selected by the local operator. This is optional. Without `--delivery-profile` or a confirmed `--connect-site` binding the personal browser can read a delivery summary but cannot launch the host. Only use a separate, trusted checkout. Keep the private link to yourself. Anyone with it can approve the selected program under your OS identity, including operations with model costs. A write list detects unexpected changes after a step. It cannot isolate a program or undo its effects.

For a static site, suppose your own loopback server serves `index.html` at `/`, with `ui.js` and `style.css` at the root. You want the visible heading to become “New” while the footer stays “Service desk”. Set `PROJECT` to the dedicated directory, `PROFILE` to a new file outside both the workspace state and project roots, and `HOST_PROGRAM` and `CHROMIUM` to the authorized absolute executable paths. Use the actual origin, file names, selectors and expected text.

```sh
clinx deliver web-profile --root "$PROJECT" --base http://127.0.0.1:7100 \
  --page index.html --asset ui.js --asset style.css --config package.json \
  --write index.html --write ui.js --selector h1 --expect "New" \
  --protect footer --keep "Service desk" --host codex \
  --executable "$HOST_PROGRAM" --browser "$CHROMIUM" --save "$PROFILE" --json

clinx serve --root "$PROJECT" --delivery-profile "$PROFILE"
```

1. This creates a file without running a project command. Review its contents before using it. Omitting `--save` prints the profile. Existing files cannot be overwritten. Use `--path` to change the entry URL path, `--asset` once per required loaded asset and `--write` once per writable file. The files must already exist. The build recipe defaults to the configuration file. Supply `--recipe` to select a different fixed file. The site must serve the declared bytes directly and load the assets without undeclared resources. The two checks use distinct selectors on a fresh page. This shortcut does not start a server, run a build or approve repairs. Choose `--host claude` with its corresponding program, or `--host command` with a trusted executable that reads the JSON prompt on stdin. Only `command` accepts `--editor` for a fixed script relative to the root.
2. For the editable path, describe your task and choose **查看建议**. In the confirmation screen choose the right end state and click **加入项目验证项**. Compare the required behavior and the protected example against the request. Review the existing manual checks separately. Adding the profile preserves them. If a check ID or combination conflicts, resolve the conflict before delegating. A local profile covers all its automated checks. Team recommendations and unrelated manual checks need their own review.
3. Open **核对本机交付**. Review the source and artifact scope, commands, consumer, checks, repair count, prompt, expiry and costs. Including previously locked skills requires an explicit choice and a fresh preview. **授权本次交付** starts that reviewed request. Use the original host question to allow or decline an additional operation. These choices cannot authorize acceptance or release.
4. A refresh reads the current request. After a connection loss, look up the original ID before initiating any other work. **停止交付** requests interruption. Stopping the local server also asks its running job to stop. A force quit can leave effects unresolved. Follow the recovery instructions below. A changed or missing profile invalidates further dispatches when observed. Restart after checking it. Prior unsubmitted previews do not survive a restart. Use the CLI to inspect prior jobs even when serving without the profile.
5. Inspect the actual preview and consumer checks. Complete outstanding manual checks and decide independently. A green automated result alone cannot accept the task.

### Reuse a site across text changes

By default both expected values are fixed. A recognized direct label request conflicting with either value stops delegation. The check is limited to simple requests and the two visible text checks generated by `web-profile`. Compare every proposed check with your request, including the selector. The parser cannot establish which control you meant or catch every conflict.

If the same heading changes often, the person configuring the site can add `--task-label "homepage title"` to `web-profile` above and save to a **new** profile. That names the control at `--selector`. Keep `--expect` as the template value. Enter “Change the homepage title to Spring, keep the footer Stable.” with a profile protecting `Stable`. The preview shows Spring. A separate request for Summer gets its own check. Each change requires its own authorization. The expected visible text in the work and in the browser assertion change together. The original file, previous work, selector, protected value, paths, programs and permissions stay fixed.

Use the exact place name, ignoring English case. For example, `--task-label 首页标题` takes “把首页标题改成 Spring，保留页脚 Stable。” Quoting simple multiword labels can help. Only a narrow set of Chinese and English UI names and short literal values are recognized. Missing or ambiguous values, other locations and conflicting protection cannot use this template. Use a separate profile for other jobs. Extracting a profile from a plan keeps fixed values.

### Start from the home page

For a text-only change in a personal workspace with that trusted profile, try “Change the homepage title to New, keep the footer ‘Service desk’.” Choose **核对本机交付**. Check the proposed outcome, what must stay unchanged, what the site checks actually observe, writable files, program, possible costs and expiry. If the profile tests something else, cancel and correct the profile or choose **编辑目标与检查**. Clinx can suggest concrete checks for simple label changes. You still decide whether the checks match the request. Previewing or cancelling creates no work, starts no program and makes no request to the site.

**保存并授权本次交付** grants one reviewed request. Clinx rechecks the plan before saving, confirms the new work by its own receipt and checks again before reserving the delivery. If only the work was saved, review it there before starting a fresh delivery. If the reply is lost, look up the original save and check the linked delivery separately. Never infer execution from a saved work item. The host may still request permission. Review the actual result as in steps 4 and 5 above.

Use **查看建议** for documents, investigations, unresolved rules, custom checks or conflicting profiles. The shortcut does not select skills or grant release permission. A new preview is needed after expiration or a server restart.

If the state directory, database or delivery journal is replaced, stop and check the original files before restarting. If the final write fails, the process tries to record an unknown outcome. A persistent disk failure can leave a running marker after a restart. The command line reports this reservation as `running` with `reconcile` set. A web server that cannot confirm the original running operation shows `unknown` and retains the reservation. A different process may still be active. Reconcile the original request and its effects before retrying. Keep the [state identity files](operations.md) with their databases.

For a build pipeline or a page with interactions, use the plan below. Once you have a work item with matching checks and a reviewed plan, `clinx deliver profile --file plan.json --save "$PROFILE" --json` extracts the addressed checks and combinations. It drops the work ID, skill selection, feedback selection and deadline. The new preview binds these to the chosen work. Both profile commands accept `--title` and `--ttl` in seconds, default 600, range 30–86400. The profile is a regular, unlinked file up to 512 KiB. Give each of its exact roots with `--root`. The web workspace accepts one selected profile. A profile can name a program or an existing session, so review it as carefully as an executable.

## Bind the work

This example assumes the operator already has a local service that serves the exact current bytes of `result.json` at `/value`. The explicit editor reads JSON on stdin and edits `data.json`. The builder produces `result.json`. Replace paths, port, work ID and deadline. Set `expiresAt` once to an absolute Unix time in milliseconds within the next 24 hours. The example contains an expired placeholder.

```json
{
  "work": "filter",
  "root": "/absolute/path/to/checkout",
  "writable": ["data.json", "result.json"],
  "host": {
    "host": "command",
    "executable": "/absolute/path/to/node",
    "args": ["editor.mjs"],
    "inputs": ["editor.mjs"]
  },
  "buildCommand": {
    "executable": "/absolute/path/to/node",
    "args": ["build.mjs"],
    "inputs": ["build.mjs"]
  },
  "build": {
    "label": "Filter preview",
    "summary": "Retain a saved choice when filtering",
    "configuration": "settings.json",
    "components": [
      { "id": "app", "source": ["data.json"], "recipe": "build.mjs", "artifact": "result.json" }
    ]
  },
  "probes": [
    {
      "base": "http://127.0.0.1:7100",
      "combination": "local",
      "bindings": [{ "id": "app", "kind": "asset", "path": "/value" }],
      "tests": [
        {
          "kind": "http",
          "check": "rows",
          "path": "/value",
          "status": 200,
          "assertions": [{ "field": ["rows"], "is": 2 }]
        },
        {
          "kind": "http",
          "check": "kept",
          "path": "/value",
          "status": 200,
          "assertions": [{ "field": ["kept"], "is": true }]
        }
      ]
    }
  ],
  "maxRepairs": 1,
  "expiresAt": 1
}
```

```sh
clinx show filter
clinx deliver preview --file plan.json --json
clinx deliver run --file plan.json --approve "$DIGEST" --request filter-1
clinx deliver status filter-1
clinx show filter
```

Preview starts no project program. Review the exact plan, file and executable identities, work revision, suggested context and generated prompt before copying the digest. Run recomputes the preview. A changed plan, work sequence, tree or selected input requires another review. Use a new deadline and request for a deliberate second run. Sending the same approved request retrieves its record.

- For [native hosts](execution.md), set `host.host` to `codex` or `claude` and provide the absolute binary without command arguments. Only Codex supports an explicit inactive session. Each invocation starts fresh unless a session is pinned. The prompt supplies the goal, allowed writes and static guidance. Repair adds the diagnostic category and failed check IDs. Additional native approval questions remain separate. Use the action ID and approval shown in delivery status with `clinx execution status` and `answer`.
- Optional `skillTask` selects a previously [locked task](skills.md) under the same state directory’s `skills` library. The reserved web key is `work-` plus the digest of the project, work ID and revision array. Each host call rechecks the lock, project, exclusions, expiry, withdrawals and exact entry bytes with no extra permissions. The preview shows the entry text being sent. Reading a skill gives no evidence of adoption or improvement.
- Every required and protected automated pair needs its own test. Each probe must identify all declared components. Bind a static asset by exact bytes. For a live service use its route, artifact header and instance header. These depend on the service telling the truth. Web checks require a browser test and explicit absolute `browser` executable. Browser navigation must match a declared asset or service. Include a positive visible result. Bind any expected request to a service route. Browser verification admits reviewed same-origin GET resources and disallows redirects. For mixed HTTP and browser testing, put the companion assets and the consuming browser trial in the same probe. Device, source and final-data checks need other observers. Manual criteria remain open. The generated `DeliveryPlan` schema describes the file format.
- With a build command, the editor writes only authorized source files and the build writes only authorized artifacts. Without it, the editor can produce both. Declare relevant scripts under `inputs`. Configuration, recipes and command inputs are fixed. File comparisons run after steps. They cannot prevent edits, undo them or see changes outside the observed files. The checkout limit is 8,192 entries, 32 MiB per file and 128 MiB overall. Directory trees named `.git` and `node_modules` are skipped. Use direct, unlinked files. Processes inherit current OS access, environment, installed hooks and host settings. There is no sandbox or protection against a malicious program.
- The initial attempt has zero automatic repairs by default. A plan can allow one or two. A repair requires a confirmed failure on the delivered components. Repeated content, a new failure, failure sets that do not shrink, changed protected files, ambiguous evidence or an expired authorization stop the loop. A process exit or a host claim alone cannot satisfy a check.

For a custom location, set `STATE` to the private root containing the personal work. Delivery and operations use the root. `skills --state` points directly to the skill library. For a locked task named `change1` and a plan containing `"skillTask": "change1"`, use these paired paths.

```sh
clinx skills inspect change1 --state "$STATE/skills"
clinx deliver preview --file plan.json --state "$STATE"
```

## One change across projects

Use a full plan for a client and a separately checked out service. The following fragment assumes both run directly from source. Merge it into your plan, set `root` to the client, omit `buildCommand` and supply your own checks, host, probe bindings and deadline. Verify the page asset and service version separately. Check the request, the **entire** relevant response and the displayed results. Capturing two directories alone proves none of these.

```json
{
  "links": [{ "id": "api", "root": "/absolute/path/to/service" }],
  "writable": ["client.js", "@api/list.js"],
  "build": {
    "label": "Results",
    "summary": "Keep the filter on page two",
    "configuration": "config.json",
    "components": [
      { "id": "page", "source": ["client.js"], "recipe": "config.json", "artifact": "client.js" },
      {
        "id": "service",
        "source": ["@api/list.js"],
        "recipe": "@api/config.json",
        "artifact": "@api/list.js"
      }
    ]
  }
}
```

```sh
clinx serve --root "$CLIENT" --root "$SERVICE" --delivery-profile "$PROFILE"
clinx deliver recovery "$WORK" --root "$CLIENT" --root "$SERVICE"
```

- Select every participating root explicitly. Use one primary and up to 11 named, disjoint directories, separate from private state and the profile. Give each a captured source. The file and byte limits above apply across all roots together. With links, the primary project's top-level names cannot begin with `@`. A linked path works in source, artifact, recipe, configuration and writable lists. Program arguments and `inputs` keep their usual meaning from the primary working directory.
- If only the client may change, remove `@api/list.js` from `writable`. Keep the service component and its probes. To edit both with a native host, explicitly set `"writeLinks": ["api"]` inside `host`. Name exactly the linked directories the editor needs. Omit it for protected dependencies, build-only writes and command hosts. Native access covers whole directories. File checks detect changes after a step and cannot undo them.
- Review the plan and generated prompt. Supply every directory to `serve`. An active or unresolved delivery holds the participating directories within that local journal. Recheck the original request and roots before resuming. A changed directory or a different repair base requires fresh review. Separate states and other programs do not share this reservation.

### Reproduce before editing

For an existing page and service in different directories, prepare a reviewed profile with links as above. Run the two components yourself in a trusted disposable local environment. Include the currently built artifacts. The profile still needs the editor, the browser, all permitted roots, the maximum writable file list and the tests. You can use the same inputs across failures without deciding which project is at fault. Keep the maximum small. A direct delivery outside this flow uses its original list.

1. Include a required HTTP test and a required browser test in one probe and combination. Give the HTTP test status 200, exactly the browser's expected request path including the query, and the same JSON assertions in the same order as `responseAssertions`. Bind the page, scripts and service to the artifacts they actually consume. Include a passing control, such as paging without a filter. See [probe details](probes.md).
2. Enter a concrete change request and select **先复现再改**. Inspect the actual addresses, files, checks and steps. Opening this review makes no application request. **只复现，不修改** runs the tests against what is currently running. Version checks also make GET requests to applicable bindings before and after the trial. Browser scripts and interactions can have effects. Use only data and actions safe to repeat. Stopping cannot reverse effects. The editor and build do not run and no work is opened.
3. Compare the findings. If the planned query succeeds directly but the browser sends a different one, investigate the client. If the correct browser request and its direct counterpart both produce incorrect results, check the bound service. If the browser sends the wrong query and the matching direct test also fails, investigate both. This localizes the observations. It cannot prove causation. Missing or contradictory observations, mismatched versions, failed protections and ambiguous ownership withhold a suggestion. Passing the configured checks can still leave the user's actual problem untested.
4. Only a supported failure offers files. Clear any unnecessary selections. The selection covers declared source files and, without a build, required outputs of the implicated components. A separate builder can still regenerate its authorized outputs. Review those independently. **核对本次修改** prepares a new first delivery. Replacing that review invalidates the old permit. Check the prompt, directories, file list, native access, remaining manual checks and cost. Only **保存并授权本次交付** starts the edit. A reduced selection can leave defects unaddressed. Rerun all protections and review the actual outcome.

For a multi-asset page, attribution requires a unique request and a matching external script in the main frame. The reproduction may read Chromium network and script metadata locally. It matches the initiating frame and script to an observed asset with verified bytes. Inline scripts, ambiguous requests, unsupported instrumentation or differing bytes can prevent attribution. The initiating script can be a shared helper. Inspect the actual caller before authorizing. With a single page asset the suggestion refers to that component as a whole. Shared files, incomplete declared permissions or a non-unique bound service can prevent a suggestion. Do not expand the list just to make a recommendation appear.

Trials use a separate in-memory ledger with no real delivery or acceptance. The process holds at most sixteen review records, subject to the profile deadline. A trial is limited to five minutes and the remaining review time. If a response is lost, query that request in the same session. A lookup never starts a trial. After expiry, eviction or restart, check external effects before starting over. Another local delivery overlapping the observed roots in the same journal invalidates the comparison. Separate journals and unrelated programs can still run. Files are checked again before editing. A running service may change independently.

A separately authorized edit carries a short summary of failed checks and applicable differences in its reviewed prompt and local delivery record. The summary can include component IDs and reviewed parameter names. It cannot supply approvals, raw responses or a passing result. Retest the delivered version. If a list leads to another action, independently check which record actually opens.

## Repair a reported problem

With open feedback, a new local delivery requires a complete work view and 1–12 distinct open reports from that work. If a report already has a passing observation, check whether it is resolved before asking for more edits.

### Choose what to send

1. On the affected check and combination, use **反馈问题**. To record the original steps, select **补充复现步骤与前后状态**, then **预览反馈** and **确认提交反馈**.
2. On the work page, choose **根据反馈准备修复**. Tick only the reports to address. Review the prefilled reproduction details or enter them for a description-only report. Remove sensitive information yourself. Edits here leave the original report intact. Each selected automated check, including an exploratory one, needs a probe for that exact combination and check. If disabled, add the missing probe and restart with the reviewed profile. Manual checks still require a person.
3. Choose **核对修复计划** and expand **查看发送给宿主的内容**. Check the destination, data, write scope, costs and repair limit. Use **返回修改复现内容** to revise the text. Only **授权本次交付** starts the reviewed operation.

For the CLI, read `issues` in `clinx show filter --json`. Copy the `id` of an entry with `resolved: null`. Merge this field into the top level of the full plan above, replace the example ID and renew `expiresAt`. Use trimmed, nonempty lines of visible text. The limits are 600 UTF-16 code units each for `before` and `after`, and 1–8 steps of up to 240 units each.

```json
{
  "followUp": [
    {
      "issueId": "replace-with-report-id",
      "before": "A saved filter is selected.",
      "steps": ["Apply the filter", "Reload the page"],
      "after": "Two rows appear but the saved choice is cleared."
    }
  ]
}
```

Run `clinx deliver preview --file plan.json --json`. Inspect `prompt` and the full plan before copying that preview’s `digest` into `DIGEST`.

The host receives the usual goal, context, write scope and any selected skill text. Each `prompt.followUp` entry adds the four fields above plus `check`, `combination` and `original` with the report’s `candidate` and `revision`. Clinx omits the original description and unselected reports. Anything copied into the fields is sent. Each host call receives the same approved details with `round` and `diagnosis`. Retries add the next action and failing pairs. The steps are guidance for the host. Only the declared probes run as automatic checks.

To authorize this plan, use a fresh request ID.

```sh
clinx deliver run --file plan.json --approve "$DIGEST" --request filter-fix-1 --json
```

### Check the version and the result

- Preview reads the declared sources, artifacts, recipes and configuration to match the current candidate, even for an older report. If a goal revision cleared the current candidate, all selected reports must refer to one original candidate matching those files. On `FEEDBACK_BASE`, preserve local edits and use a matching checkout or [deliver the current build](work.md) separately first.
- A missing or invalid selection can cause `FEEDBACK` before dispatch. Run rechecks the approved preview. Changes to the reproduction text, feedback, work, files or program bindings can invalidate approval or stop further steps. Check the original request and actual effects before previewing and authorizing a new request.
- The approved edit runs even with `maxRepairs: 0`. Only failures on selected automated pairs can trigger additional edits. A previously passing mandatory check outside the selection that now fails stops the loop with `REGRESSION`. Other unselected mandatory failures stop it with `UNSELECTED_FAILURE`. Inspect the evidence and reconsider the scope before another edit.
- Even if all probes pass, open feedback leaves the delivery `blocked` with reason `FEEDBACK`. Both `deliver run` and `deliver status` exit 1 for this record. Check `clinx deliver status filter-fix-1 --json` for `rounds`, `current.candidate` and `stillCurrent`, then refresh `clinx show filter --json`. A new version may already be available. Only a still-current `ready-for-review` result gives `deliver run` exit 0.

### Confirm each fix

Look for `retest.state` equal to `ready` on the report. This requires a fresh, applicable pass recorded after the report on the current version for the same check and combination. Resolve any conflicts first. The reporter or authorized reviewer should repeat the original steps and compare the actual result.

- In the browser, choose **确认已解决** and give a reason. For a structured report, tick **已按上述步骤在当前版本复验** before choosing **关闭本条反馈**.
- For [clinx apply](work.md), prepare a `close` command. From the latest `show` result, copy `work`, `rev`, `candidate` and `window` from the `work` object, set `expected` to `work.seq` and copy the top-level `evidence`. Include a new `requestId`, the `issueId` and your `reason`. For a structured report, include `confirmed` with the exact `event` and `finding` reviewed in `retest`.

If the observation changes, check it again. Closing one report leaves the others open. Acceptance requires a separate decision. The original delivery record retains its outcome.

## Check the last delivery before starting another

For example, the host finished changing a heading. Chromium saw the wrong heading and the correct footer. The server stopped before you read the result.

1. Open the same personal project, with the same private state. Run `clinx deliver recovery filter-1` for the active or latest request. Add `--project PROJECT` and `--request REQUEST` to select a specific project and receipt. No profile or host is needed. The summary excludes prompts, paths, question text and session identifiers. `sameRoot: null` means the directory was not compared. A matching directory does not prove unchanged files. The browser can read the same steps. A saved answer and one claimed by the host adapter tell you different things. Neither proves the action took effect.
2. To consult Codex, restart with the original project, explicit `--root` and a trusted `--delivery-profile`. Open **查询原 Codex 回合**, inspect the program, directory, session, turn and limits, then choose **确认查询**. This starts a process with your OS privileges to read the recorded thread. It does not submit a turn, change evidence or release anything. Each offer is single-use for up to three minutes on this server. After a lost reply choose **重新核对查询条件** before deciding whether to read again.
3. **用原会话核对新计划** may appear after an unsuccessful verification. It requires the latest blocked delivery, a confirmed completed host turn at the idle tip, current checks with an actual failure, and no unresolved feedback. Review within three minutes of the read. The preview rechecks the build against the measured candidate. The prompt identifies failed checks and previously passing checks to protect by combination and check ID. It excludes page contents and response bodies from this diagnosis. In the example, check the heading and footer entries before approving a new request. A regression stops automatic repair.
4. Review new host questions separately. Inspect the new page and decide on acceptance only after verification. A web failure without a specific request diagnosis calls for checking the actual page first. Missing or conflicting observations, a different version, or an unknown execution require separate investigation. Claude and plain commands support local receipt lookup only.

### A new report on the checked build

Suppose the visible title and footer both pass but the title lacks its language attribute. Report this on the title check and record how to inspect the attribute. A successful title text check alone cannot confirm this report.

When the original delivery reached review and a new report is waiting, query its Codex turn as above. **用原会话核对反馈** requires the latest delivery, its final probe receipt, the same build, revision and observation window, and current passing checks. Select up to twelve eligible reports explicitly. Edit the reproduction text for sharing and review what will go to the original conversation. Unselected reports are excluded from the new prompt. Previous conversation content can still be visible to the host. Approve the new plan and any new questions separately. If the conversation or version has changed use the [regular feedback flow](#repair-a-reported-problem).

On the new build, check the actual language attribute using the reported steps. The original reporter must confirm each resolution. A passing observation cannot close a report or accept the work by itself.

## Inspect an interruption

`ready-for-review` leaves the acceptance decision to the reviewer. `stillCurrent` compares work and evidence history. Status does not reread the checkout. Use `show` to inspect evidence and feedback and check the current files before deciding.

For `blocked`, check the reason. With `RESOURCE_CONFLICT`, another operation held a resource and the last host or build step never started. Earlier steps may have changed files or recorded a result. Wait for the resource to become available and check those changes. This request needs no manual release. Repeating it only reads its record. To run again, review a fresh preview with a new deadline and authorize a new request.

For `unknown`, expired `running`, or a missing response, start with the original request. The private request journal records intent before dispatch. A missing receipt cannot establish that no effects occurred.

Inspect the original process, host session, local changes, service data and work receipts. Resolve a pending probe on the work with its original operation ID. Confirm shutdown and effects before releasing a held execution. When reconciled, use `clinx deliver release filter-1 --approve "$DIGEST" --review "Describe the original effects and checks"`. An interrupted running record is eligible two minutes after its deadline. Release clears the local delivery hold only. It keeps the previous observations, restores no files and starts no program.

After building, run `node --test test/delivery.test.mjs test/delivery-lease.test.mjs`. Set `CLINX_TEST_DELIVERY_BROWSER` to a trusted Chromium executable for the browser cases. These tests exercise original local programs, resource conflicts, HTTP responses and a host protocol fixture. They do not measure live model quality or user gains.
