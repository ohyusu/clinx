# Team review

[简体中文](team.zh-CN.md) · [Work](work.md) · [Recovery](operations.md)

## Operator setup

Choose an empty PostgreSQL database dedicated to this service. Use a trusted operator account with access to its public schema. Set `CLINX_DATABASE_URL` in the operator's private environment. A direct database user can change project records outside the application. Keep these credentials off member devices. First use installs the schema in the chosen database.

```sh
clinx team init --project transit --actor lead --json
```

Store the returned owner token privately and provide it as `CLINX_TOKEN` for membership changes. Avoid logging terminal output or placing secrets in command arguments. Issue each user a separate token through a trusted channel. The server needs the database connection only.

```sh
clinx team member --project transit --actor maker --epoch 0 --roles contributor --json
clinx team member --project transit --actor qa --epoch 0 --roles reviewer,verifier --json
clinx team member --project transit --actor observer --epoch 0 --roles reader --json
clinx team serve --project transit --port 8134
```

Each user belongs to one project per grant. By default every role can read the project's full work history. The owner manages grants and can hand over reviews, revise scope, archive work or reconcile a stopped operation. A contributor opens work and the named executor supplies the delivery. The verifier can run an approved consumer check from a trusted operator station. A reviewer can record manual observations. Only the assigned reviewer decides. A shared goal requires independent review and its executor cannot verify or accept it. Named accounts require real identity checks outside Clinx.

To rotate a credential use `team member` again with the current epoch. Each change increments it. For example, `clinx team revoke --project transit --actor qa --epoch 1` revokes the first grant. Old observations and decisions from that epoch lose effect. Another owner must change an owner's permissions. An existing transaction can finish a read from its original snapshot. A subsequent read or write checks current membership. Revocation cannot recall exported copies or undo external work.

## Member workflow

The process listens on IPv4 loopback only. Use that same workstation for a private test. For network access put it behind an operator-managed HTTPS reverse proxy, set `CLINX_PUBLIC_ORIGIN` on the server to the exact external origin without a trailing slash and preserve the external Host, Origin and Authorization headers. Forward the entire root, disable caching, limit request rates, and exclude credentials, bodies and private URLs from logs. Use a dedicated origin. TLS termination, SSO and directory sync are external.

Open the service URL in a browser and enter the assigned token. It remains in tab session storage. Sign out on a shared machine. A pinned version link excludes the token and requires membership. If work or evidence changed, inspect the old manifest and differences before opening the current version. For handoff, expand the work actions, enter a reviewer or leave the field blank for voluntary claim, and give the reason. Old opinions stay in history. Reassigning to an earlier reviewer does not reinstate decisions.

Open **我反馈的问题** or run `clinx list --filter reported --project transit` for active work where you reported an unresolved issue. This follows the reporter across reviewer handoffs and new deliveries. The page brings your open reports to the top of the feedback section. A different build still needs verification. The entry leaves this view once all your reports on that work are closed or withdrawn. Archived work is listed separately. The `mine` filter tracks the current reviewer.

For CLI access set your own `CLINX_TOKEN` and use the origin below for loopback or the approved HTTPS origin for a team. Leave `CLINX_DATABASE_URL` unset. Use an unused file name and review the draft before starting. The draft uses your local project. Work commands send only the specified data.

```sh
export CLINX_TEAM_ORIGIN=http://127.0.0.1:8134
clinx draft "Keep the district selected on the next page" --root . --project transit --json > team-goal.json
clinx start route-1 --file team-goal.json --request open-1 --project transit
clinx list --filter all --project transit
clinx show route-1 --project transit
clinx history route-1 --project transit
clinx receipt open-1 --project transit
```

Members can also use `apply` and `manual`. Automated checks, administration, study writes and native commands have no remote launch endpoint. Ordinary JSON requests are limited to 2 MiB. The dedicated file upload route has a separate limit. The member CLI rejects redirects, responses over 32 MiB and replies taking over 20 seconds. If a write reply is missing, use the same actor and request ID to check the original receipt before retrying.

## Share one delivery from a private workspace

A personal version link works only on that machine while its service runs. On a current delivery select **交给团队复验** to prepare a new team work item. Enter the destination, contributor, optional independent reviewer, public goal and the actions and results to check. This form supports one manual test combination and a 24-hour observation lifetime. For different combinations, automated checks or another lifetime, use the file format below.

Preview all outgoing fields locally. No credential or team request is needed. Download the plan into a private folder. Keep it local as it includes the source work ID. Use the displayed commands with the same workspace and actual filename. The project flag selects the personal source. The destination is in the file. Verify the complete payload and digest before approval. The approved transfer creates a review of the same build. It does not upload the application or supply access to its environment. Arrange access independently and give the reviewer the destination work ID. To send actual files, follow the file sharing section below.

In the personal environment unset both `CLINX_TEAM_ORIGIN` and `CLINX_DATABASE_URL`. Create a separate team goal in `share.json`. The example assumes a local delivery on `route-1`. Only use this destination for an authorized local test.

```json
{
  "origin": "http://127.0.0.1:8134", "destination": "transit", "work": "route-2",
  "from": "route-1", "requestId": "review-2", "label": "District selection",
  "summary": "Review the second page using public test rows.",
  "goal": {
    "title": "District selection", "detail": "Select East and request the next page.",
    "finish": "preview", "restrictions": ["Use the approved test dataset"],
    "executor": "maker", "reviewer": "qa", "freshnessSeconds": 86400, "independent": true,
    "checks": [{"id":"rows","subject":"web","when":"Turn to page two","expect":"Every row belongs to East","method":"review","category":"required"}],
    "combinations": [{"id":"test","environment":"staging","consumer":"browser","data":"districts-v1","checks":["rows"]}]
  }
}
```

```sh
clinx share --file share.json --json
clinx share --file share.json --approve "$REVIEWED_DIGEST" --json
```

Preview needs no token and makes no team request. Inspect the entire `send` object, including component names and hashes. Set `REVIEWED_DIGEST` from that exact preview and `CLINX_TOKEN` for the target contributor before approving. Changes in local sequence or payload invalidate approval. One transaction creates the team work and delivery. A repeat with identical inputs returns the original receipt. The private goal, notes, evidence, issues, source, original summary, preview and decisions stay local. Share any essential open concern explicitly in your reviewed wording. The new work needs fresh independent checks. There is no ongoing sync or transfer of host permissions.

## Send a component file for review

Registration and `share` transfer a manifest. To also transfer a matching file, the operator can start `clinx team serve --project transit --port 8134 --artifacts`. Upload and download are off by default on the service. Allow 11 MiB of JSON for the upload route only, account for base64 expansion and limit concurrency at the proxy. Keep the database and its backups private. Trusted operators connecting directly to the database can run the same commands independently of the HTTP switch. Their preview includes a fingerprint of the resolved endpoint, database and role.

In the team view, the assigned author chooses a component and file, previews the digest locally and confirms the destination, audience and expiry. Copy the version link **after** sending. The reviewer opens that link, signs in and verifies the download. A stale link shows a read-only manifest. The service does not execute or serve the file as a page. The format is declared by the author. Open only trusted files in an appropriate environment. A matching digest identifies the bytes. The reviewer must still exercise the actual consumer and record the result separately.

### Register a new delivery and send its file together

For a first delivery or a replacement, choose **交付并分享文件** in the team view. Select the manifest produced by `clinx capture` and the actual component file. Review the full manifest, including any preview URL and description. Check which shares will disappear and who may read the new file. On confirmation the new candidate, one file and a single receipt are committed together. A failed write preserves the previous version. Open feedback carries forward. Verification and review start afresh on the new candidate.

The CLI can save a plan for review. The following example assumes an open work and a new manifest. Run the first command and review the destination, grant, audience, expiry, manifest, component digest and effect on the previous version. Then set `REVIEWED_DIGEST` to the approved plan's `digest` and run the second command. This is a new delivery, so omit the separate manifest submission.

```sh
clinx artifact preview route-1 --project transit --delivery candidate.json --component web --file ./route.html --format html --plan review.json --json
clinx artifact send route-1 --project transit --plan review.json --file ./route.html --approve "$REVIEWED_DIGEST" --request route-build-2 --json
```

Use a new private plan filename. The plan contains the preview, including the supplied manifest text. Keep local paths, secrets and private data out of that text. The command does not store the selected file's path, bytes or team credential in the plan. Without `--until`, a saved plan fixes expiry one hour from preview. The second command checks the approval against the file, workspace and live grants again. If the reply is lost, look up `clinx receipt route-build-2 --project transit` before submitting anything else.

### Send a component of an existing delivery

For example, use a delivered `web` component whose artifact hash matches `route.html`. The author previews and sends with the same expiry and the reviewed `digest`. Use the upload receipt's `seq` or `artifacts[].seq` as `FILE_EVENT`. Run `show` and `save` with the recipient's own grant, then `withdraw` with the author's or owner's grant.

```sh
until_ms=$(node -p 'Date.now()+3600000')
clinx artifact preview route-1 --project transit --component web --file ./route.html --format html --until "$until_ms" --json
clinx artifact send route-1 --project transit --component web --file ./route.html --format html --until "$until_ms" --approve "$REVIEWED_DIGEST" --request route-file-1 --json
clinx show route-1 --project transit --json
clinx artifact save route-1 --project transit --event "$FILE_EVENT" --file ./received.html
clinx artifact withdraw route-1 --project transit --event "$FILE_EVENT" --reason "Review finished" --request retire-file-1
```

- Each component can have one file of 1 byte to 8 MiB, up to 16 MiB per work including expired and inactive files. Choose `html`, `text`, `png`, `pdf` or `binary`. Use a new destination. The CLI refuses to overwrite it. Local filenames and paths stay local. The file itself may contain private data.
- By default only the author and assigned reviewer can download. A handoff or grant rotation invalidates a named share even if the same reviewer returns. Withdraw it and preview again. To include **all current and future readers of this work**, explicitly select that scope or add `--audience work` to both commands. A change of reviewer alone leaves that broader scope intact. Work readers can see sharing metadata and withdrawal reasons in history. An owner can withdraw a named file without download access.
- Use a future Unix timestamp in milliseconds within seven days. Expiry blocks retrieval. Withdrawal, replacing the delivery, revising the goal and archiving remove the managed file. Earlier backups, in-flight transfers and saved copies remain outside recall. A new verification window alone keeps the file. Withdrawal during a pending check can interrupt submission of its result. Reconcile the original operation before continuing. When an upload reply is missing, use `clinx receipt route-file-1 --project transit` before taking further action.

### Return to a reported interaction

Use a trusted, standalone HTML delivery approved for local execution. Suppose a reviewer checks “In stock” and selects Moss, but sees a red swatch. On a new delivery they can restore the filter and select Moss themselves to compare the swatch. This option requires an available team HTML share. Independent review in existing tools remains available.

1. Keep your own team connection and project identity. Set `CLINX_BROWSER_EXECUTABLE` to an approved absolute Chromium path, or pass `--browser`. On the work page expand the local trial under this delivery's files, choose a check and combination and copy the local command. It includes the share event and expected `--candidate`, with no credential. Alternatively replace the example IDs below. Initial viewport defaults to 390 × 844 CSS pixels. Width and height ranges are 320–1440 and 320–1200 respectively.
2. Open the private loopback URL printed in your terminal. `--json` returns `url` and `port`. Anyone holding the link can act as you. Keep it private. Reopen the original link if reload loses its identifier. The session ends within 30 minutes or when the grant or file expires. Stop earlier with Ctrl+C. Check the source, environment and digest. Scripts run only when you explicitly start or restore.
3. Tap a button, checkbox or its associated label in the image, or use the action list. Use the list for drop-down options. The suggested step is highlighted in the available controls without moving it to the front. The decision controls precede the expanded steps. A tap identifies an available control. Feedback and restore use the checked control name and state. Take up to eight actions. If something is wrong, describe the initial state and actual result and review the preview before submitting. All work readers can see feedback including the viewport, candidate, component, share event, control names and choices. This can be a wider audience than the file's. Screenshots stay local. Omit sensitive details and use ordinary redacted feedback if needed.
4. On the new delivery choose the return option, check the original report and use the new event. `--issue` reuses the check, combination and viewport. Restore starts with a clean browser context and repeats all but the last action by name and state. **Perform the last action yourself** and check that the data remains comparable. Reassess mismatches or renamed controls. Different steps cannot directly confirm a fix in this session.
5. For a single component with a manual web or experience check, an eligible reviewer can record an observation. Only mark a pass if the environment, viewport and sample support this judgment. The session rechecks the displayed image and controls before submission. If the sequence matches and this observation is an applicable pass, the reporter or authorized reviewer can separately confirm and close the issue. Acceptance still requires a separate decision. Verify automated checks and multi-component use independently. If a reply is unconfirmed, look up the original receipt before any retry.
6. The preview scrolls independently of the confirmation controls. Expand the receipt after recording an observation. The final view lists this session’s confirmed actions, event numbers and supporting details for comparison with the original report. Return to the work page for durable records after the session ends. A review without verified component identity cannot close an issue with a captured scene. Optionally declare who operated the interface. The default is unspecified. The system does not verify this declaration. When closing, you can insert the observation number by choosing **引用观察**. This preserves any existing reason. You still need to check the outcome, tick the confirmation box and review the preview before submitting.

```sh
clinx artifact revisit palette --project transit --event 2 --check color --combination local --width 375 --height 812
clinx artifact revisit palette --project transit --event 4 --issue ISSUE_ID
```

Only standalone UTF-8 HTML and enabled, uniquely named native buttons, checkboxes and single-choice drop-downs within the viewport are supported. Matching uses names and prior option labels. It cannot replay typed input, coordinates or arbitrary scripts. Each interaction is time limited, with up to 120 candidate controls, 60 offered actions and a 4 MiB image. External dependencies, navigation and popups are unsupported. Offline Chromium does not isolate untrusted code. Reloading identical HTML cannot guarantee identical time, randomness or business data. Return to the work page if work, access or sharing changes. Previously viewed content cannot be recalled.

## Limit a guest to one work

A team owner can issue a dedicated read or review grant after the work exists. Put a future Unix timestamp in milliseconds in `EXPIRY`. Use the trusted operator connection and issue a different identity per person.

```sh
clinx team member --project transit --actor guest --epoch 0 --roles reviewer --work route-1 --expires "$EXPIRY" --json
```

A scoped account can access the full history and future changes of that work until expiry or revocation. Share only work whose full history is suitable. Assign the reviewer separately or leave it open for claim. Other work, project studies and operator actions are unavailable. Revoke early via `team revoke` and the current epoch. Old observations and decisions no longer count after expiry. The visible tab checks membership on return and approximately every 15 seconds while visible. Offline copies and existing previews require separate controls.

## Expiry and member handoff

A project grant for a non-owner can include `--expires` with a future Unix timestamp in milliseconds. Work grants still require both `--work` and `--expires`. Another owner must explicitly change an owner grant. After expiry the service denies new access and excludes earlier observations and decisions from the current verdict. Renewing a grant creates a new epoch. The browser clears its view according to its local clock and checks again on foreground. Sleep or clock skew can delay clearing. The server checks authorization.

```sh
clinx team member --project transit --actor visiting --epoch 0 --roles reviewer --expires "$UNTIL" --json
clinx team impact --project transit --actor visiting --json
```

An owner with a direct operator connection can run `team impact` before and after rotation, revocation or expiry. The response contains the current epoch and follow-up items. Credentials, work descriptions and opinion text are omitted. Each page scans up to 25 unarchived works in ID order. Pass `next` to `--after` until it is null, even when `items` is empty. Restart when the membership changes. Refresh concurrent changes separately.

1. Look up unresolved `operation` IDs and reconcile their original effects before any retry, including after revocation.
2. Hand off `review` items to eligible reviewers. Check progress for `execute` items. An authorized person can revise the goal to replace the executor. A new revision requires fresh delivery and verification.
3. Have an authorized reviewer retest `openFeedback`. When a page exceeds 1,000 feedback records, `feedbackTruncated` indicates lower bounds. Inspect individual histories.
4. Counts in `observations` and `opinions` cover the current candidate, revision and observation window. `recorded` counts recorded rows. `sameGrant` only checks the current active epoch. Open the result to check actual applicability and acceptance.

The command is read-only. Check archived work, external actions, exports, studies and independent backups separately.
