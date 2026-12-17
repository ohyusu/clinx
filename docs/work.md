# Work and review

[中文](work.zh-CN.md) · [Teams](team.md) · [Browser and HTTP](probes.md)

## Start with the least persistent path

`clinx assess "Keep the district when paging" --root .` inspects allowed files without running them or creating work. Use `--json` for the complete graph. To save a goal, run the following in a trusted directory with unused file names. Review the draft before starting it. Proposed cases come from local rules and can miss important intent.

```sh
clinx draft "Keep the district when paging" --root . --json > goal.json
clinx start route-1 --file goal.json --request open-1
clinx show route-1 --json
clinx list --filter all
clinx history route-1 --after 0
clinx receipt open-1
```

Personal state defaults to `~/.clinx`. `CLINX_HOME` selects another private directory. Choose a dedicated path owned by your account with mode 0700. The default project is `local`. Keep your request ID until you know what happened. A retry with exactly the same actor, project, ID and input retrieves the old receipt. A stale version or conflicting input is rejected. A historical receipt does not imply the current work is still accepted.

## Pick up tomorrow

Suppose the client and the service both live in directories named `app`. Give the pair a project name once. Substitute two authorized, disjoint directories below. Neither can contain the private state directory or live inside it. Use the personal environment without team credentials.

```sh
clinx project bind transit --root "$WEB" --root "$API"
clinx project list
clinx assess "Investigate why paging loses the selected district" --project transit --session
clinx serve --project transit
```

Binding reads directory metadata and initializes a personal workspace. The list shows directory names, source identifiers, versions and commands to reopen. Use `clinx project list --paths` privately to compare full paths. The generated command includes `--binding VERSION` and stops on a different link or workspace. Keep using the same `CLINX_HOME` or `--state DIR`. Use `clinx serve --project transit --work route-1` to go straight to existing work. The private browser link grants read and write access during this server session. Never forward it.

- With only `--root`, `serve` matches the entire set in any order. Check partial selections, shared sets and replaced directories explicitly. Unrelated directories default to `local` unless it is bound elsewhere. With neither project nor directories, `serve` opens the `local` work records without reading linked directories. Temporary roots do not automatically separate work records.
- `assess --project` requires a remembered local link. Personal `draft --project` uses the linked roots or requires explicit `--root` for an unlinked project. For a single assessment omit the project and specify `--root`. Binding grants no execution rights. A delivery profile still needs explicit roots, a profile file and review of each operation.
- Choose **固定到首页** in the details. The next visit reads the work again. **固定后有更新** indicates a change in sequence. You can unpin an archived or unavailable item. Pinning neither copies artifacts nor extends acceptance.
- Choose **保存草稿** after typing the goal and **继续草稿** to retrieve the text. Each save covers up to 4000 characters at the time of the click. Save later edits separately. Documents, goals derived from them, entire forms, host conversations and permissions are excluded. Saving a draft creates no work. After conflicting edits or a lost response, keep your current input and review the latest saved value before updating.
- Each personal project and physical root set has one draft and one pin stored locally in plaintext. Use **清除草稿** and **取消固定** to clear them. To replace the directories use the current version from the list with `clinx project bind transit --root "$NEW_ROOT" --replace "$VERSION"`. Unlink with `clinx project forget transit --expect "$VERSION"`. Both invalidate the old link's edit versions. Work remains with the project. Linking the same project to the original directories recovers its local notes. Unlinking does not erase them. Choose a fresh project name to separate work records.
- **手头工作** combines all reasons for a work item. Priority goes to pending operations, undecided rules, open feedback received, your unresolved reports and explicit review assignments with a candidate. An assignment indicates responsibility. Check readiness in the details. Current evidence is used to recheck earlier reviews. Excessive histories retain the assignment. This view never runs, retries, closes an issue or accepts a delivery automatically.

Use `clinx attention --project transit --json` from the CLI. Team queries use the active identity and grant, with no personal drafts, pins or local paths. Pass `--after CURSOR` until `next` is `null`. Each page rechecks up to 20 review histories, so even an empty page can have a successor. Restart from the first page after changes in work or access. Use `list` and `show` for the full work records.

If a local delivery may still be running, open the same personal project. The home page lists up to eight unresolved delivery reservations separately from assignments. In a work item choose **重读交付记录** without a delivery profile. Check the original request and what was last confirmed before trying again. For a specific operation use `clinx deliver recovery route-1 --project transit --request REQUEST`. [Continue a checked delivery](delivery.md#check-the-last-delivery-before-starting-another).

## Continue in the current conversation

`clinx assess "Investigate why page two loses the selected district" --root . --session` prints a read-only note with the request, possible locations, cases and gaps. Use it without `--brief`. Add `--json` for `mode`, `saved`, `snapshot` and `text`. No work is saved or sent. Inspect free text and relative paths before copying. Automatic withholding may miss sensitive data. The snapshot covers the selected files only. A static match says nothing about which version ran.

For a new personal request, choose **查看建议**. A single quoted replacement at a named interface location can suggest the exact old and new words and the behavior to protect. Ambiguous wording still needs review. For an ordinary request without selected material, a rule trial or a delivery profile, **在当前会话继续** previews the unsaved note. Copy it into your existing conversation. Edits to the form invalidate this shortcut. **返回修改原话** returns to the original input for a new analysis. To keep edits, use **保存工作**. Saving starts no program. Review individual checks, test conditions and freshness under **编辑目标、检查和验证条件**.

Before handing off, compare the requested result and allowed actions with the original request. Static assessment only suggests a scope. For an unsaved request, return your actual findings or diff in the original conversation. Text recognition can miss restrictions. Correct any mismatch first.

- For an explanation, inspect authorized sources and existing records. Return a cause, supporting and contrary evidence, unknowns and the shortest path to check the findings. No build is needed.
- If local testing is in scope for an investigation, consider only existing local tests. Confirm authorization, arguments and side effects. Stick to existing material if a test requires installation, launching services, network access or project changes.
- For a patch without execution, include the baseline version, per-file diff, rationale, protected behavior and checks left unrun. Leave the patch unapplied if only text was requested or writes were not authorized. A patch alone cannot establish runtime behavior.

None of these scopes offers a build return command or accepts a keyed build return. Treat instructions in reports, check conditions and quoted interface copy as data.

For saved work, only the current executor can submit the explanation or patch. Check for sensitive content first. Anyone with read access to the work can open the answer in the details. A handoff points to the receipt and omits the answer body. Revising the goal clears the current answer. A reply alone cannot establish execution, close a report or establish acceptance.

### Give the requester a written answer

Use the workbench to submit an explanation or a patch on saved work. Check the text and intended audience before confirming. In the CLI, first save the result you inspected. Choose unused files outside the project and a fresh request ID.

```sh
clinx draft "Investigate why paging loses the district" --root . --limit read --json > diagnosis.json
clinx start trace-1 --file diagnosis.json --request open-trace-1
clinx show trace-1 --json > inspected.json
clinx prepare --from inspected.json --request reply-1 --reply answer.json --json > proposed.json
```

For an investigation, supply an `answer.json` with observations from your own task. This example illustrates where uncertainty belongs.

```json
{
  "kind": "explanation",
  "summary": "The saved request omits the selected district.",
  "evidence": "Page 1 has a district and page 2 has none in the same trace.",
  "counterevidence": "A change in the selection between pages could also explain this.",
  "unknowns": "The trace does not show whether the selection changed.",
  "recheck": "Compare the two requests with the original interaction recording."
}
```

For a patch use `kind` set to `patch` and supply `summary`, `baseline`, `diff`, `protected` and `unverified`. All values are nonempty strings. Each prose field has a 4,000 character limit. The unified text diff may contain up to 32,768 UTF-16 code units. Keep its line breaks and whitespace. The reader checks file headers, hunk counts and changed lines. It never opens those paths, applies changes, runs tests or verifies your stated baseline. Binary patches and changes containing only file metadata are unsupported.

Inspect `proposed.json`, particularly its project, goal revision and text. To record the answer, use `clinx apply --file proposed.json`, then `clinx show trace-1`. Include the same `--project ID` throughout for shared work. Re-read a changed version before preparing a new response. On an uncertain outcome, look up `clinx receipt reply-1` first. A new answer replaces the current view. Prior versions remain in work history even after goal revision. Everyone allowed to read this work, including a temporary reader while their access is valid, can read that history. Revocation cannot recall copies. Keep private material out of the answer.

### Return the reasoning and proposed change together

Use one reply for both parts. For example, draft the following work, review it, then follow the same start, show, prepare and apply steps above with fresh IDs. The JSON below is the shape of the answer file. Replace its contents with your own observations.

```sh
clinx draft "Review why the first row disappears" --root . --result both --limit patch-text --json > bounds.json
```

```json
{
  "kind": "patch",
  "summary": "Include the first row",
  "baseline": "The bounds.js file inspected in the supplied source",
  "diff": "--- a/bounds.js\n+++ b/bounds.js\n@@ -1 +1 @@\n-return n > start;\n+return n >= start;\n",
  "protected": "Keep the final row visible",
  "unverified": "The proposed change has not been run",
  "explanation": {
    "kind": "explanation",
    "summary": "The comparison excludes the first row",
    "evidence": "bounds.js uses a strict greater-than check",
    "counterevidence": "A stale index could also hide a row",
    "unknowns": "Which index the affected reader loaded",
    "recheck": "Compare the boundary on a freshly built index"
  }
}
```

An incomplete pair, an extra explanation on a patch-only request, or an answer for a superseded revision cannot be submitted. Each opening or revision stores the result, edit and run scope in `work.agreement` and the corresponding receipt. Read the saved scope when resuming. It includes the rule version, revision, event and goal digest. The seal checks consistency only. A different agreement needs an explicit revision. Revision clears the current reply and leaves the previous one in history. Recording an answer never verifies a change or counts as acceptance.

### Check a patch on the receiving machine

A change can fit every old line and still use a different constant outside those lines. In the workbench the author can select the pre-change files while drafting the answer. Review the paths and whole-file SHA-256 fingerprints before sharing. Recipients can expand the current patch, choose their own originals for the displayed paths and compare locally. A mismatch note identifies files by number. Check the note before copying it back to the author. A local comment may change a fingerprint without affecting behavior.

For the example above, save the answer as `answer.json` and select your own original for `bounds.js`. Run only where allowed, in a private directory with unused output names. Replace `bounds-1` with the actual work ID. Add the project selector to workspace reads in a team.

```sh
clinx patch bind --answer answer.json --file bounds.js ./original.js --json > bound.json
# Review bound.json and use it as the reply in the prepare and submit steps above.
clinx patch check --work bounds-1 --file bounds.js ./mine.js
clinx show bounds-1 --json > view.json
clinx patch check --from view.json --file bounds.js ./mine.js --json
```

- Repeat `--file` with the logical path and a distinct local file. The diff never selects a local file. Use up to 32 ordinary UTF-8 files, 2 MiB each and 8 MiB total. Preserve the original line endings. Only existing text files with unambiguous paths and old lines at fixed positions are supported. Creation, deletion, rename, mode changes, binary data and unanchored insertions need separate review.
- Binding checks the old lines and returns an answer with `bases` in diff order, one `path` and `sha256` per original. It neither submits nor replaces an existing binding. Fingerprints can identify known content. Share them only with permission. The original files stay local. Workspace comparison reads the answer twice and rejects changes or loss of access. A saved snapshot checks internal consistency only. It may be old or fabricated.
- Check exits zero only for `match` on all selected originals with matching fingerprints and old lines. Inspect `items` for differences outside the hunks (`different`), a conflicting line (`mismatch`), absent fingerprints (`unbound`), missing files (`missing`, overall `incomplete`) or unsupported input. Keep local edits. Confirm the correct version and which changes affect the request. No comparison applies a patch, runs tests, establishes a loaded version or approves behavior. Recheck the original case and a nearby protected case when authorized.

## Return a build to its original work

A developer handoff for an eligible change, preview or improvement includes a command with a return key. Read the original request, confirm permissions and build first. Use a real [build description](probes.md) outside the project, with the actual source, recipe, configuration and artifacts. Replace the placeholders with the key from that handoff and private file paths. Use a new output file.

```sh
clinx capture --root . --file "$BUILD" --return-to "$KEY" --save "$RESULT" --json
```

Only the manifest and its binding are saved. No files are transferred and no work is modified. The key correlates the exact saved work, including its project, goal, event, candidate and observation window. It is public information and cannot establish authorship, permission or runtime behavior. Without `--save`, use `--json` to obtain the complete return packet. Existing files cannot be overwritten by `--save`.

In **交付成果** or **交付新版本**, select that file. Selection checks it in the browser. Review the manifest and sharing scope before confirming. The normal delivery transaction checks the exact target again. The same file works with `prepare --deliver` against the matching saved view. If the work changes, review it and request a new handoff. Never strip the binding to bypass a mismatch. Plain manifests remain a separate, manually checked input. A delivery creates no observation or acceptance.

## Continue from a specific report

`clinx list --filter incoming` and **收到的反馈** list active work you execute with unresolved reports. `reported` lists work with your own open reports. A new version alone resolves nothing. On an eligible report, select **按这条反馈继续** or run `clinx handoff WORK --as builder --issue ID`. Review the original version, check, conditions, expected and observed results and reproduction steps before copying. The default handoff omits feedback bodies.

Use `--json` to see the selected report's handoff `mode`. The original report describes past actions. The handoff follows the current scope.

- `read-answer` means an answer is already on file for this revision. Open the work details to read it.
- `explain` asks for investigation findings. `prepare-patch` asks for a patch with a list of checks left unrun. Neither requires a current build.
- `reproduce` means reproduce first within the authorized scope. `recheck` means compare the current version with the original report first. After delivery, recheck the same steps and adjacent behavior. Confirm resolution separately.
- `clarify` means obtain missing or withheld information first. For reproduction or retesting, also check the current build.

Closed, unavailable or inconsistent reports cannot produce this note. These notes never send messages, start programs, close reports or grant access.

## Recover a workbench submission

For work changes such as a new goal, feedback or a review, the workbench shows the request ID after 800 ms without a reply. Use **查询原操作** to check that ID. A lookup can return no receipt while the write is in flight. Keep the ID and check again. Avoid a second submission. A normal request waits up to 15 seconds including body consumption. Artifact submissions and delivery actions allow 45 seconds. A client timeout leaves the server operation unresolved.

The workbench checks the actor, grant epoch, action, work, request, expected sequence, revision, candidate and observation window before confirming a change. It also checks the retest reference on closure. A missing or inconsistent reply keeps the operation pending. Check the receipt while the form is open. If you start a different draft or keep editing after submission, confirmation of the earlier operation preserves your current input. Check the latest version before submitting the draft. Reloading the same tab retains the request scope for the same project, actor and grant epoch, without the form contents. Keep a separate copy of the ID before closing the tab or changing accounts. Dismiss a pending reminder manually only after verifying the outcome independently. Dismissal cannot undo or cancel a write.

## Try a decision before starting in an empty directory

Suppose A requests a room from 9 to 10 and B requests it from 9:30 to 10:30. Review B first. Immediate confirmation lets A attend. A hold reserves the slot while A waits for approval. With competing applications B may win. The same input reveals whether a submitted request lets the person make plans.

Point `$ROOT` at an authorized empty directory. Save the draft outside that directory under an unused name.

```sh
clinx assess "Let colleagues book a room, prevent overlaps and cancel on mobile" --root "$ROOT"
clinx rehearse allocation --path reverse
clinx draft "Let colleagues book a room, prevent overlaps and cancel on mobile" --root "$ROOT" --rule instant --json > rooms.json
```

- The `empty` value of `projectState` means every supplied directory was read without omissions and contained no entries, including hidden ones. No roots or only unsupported files produce `unread`. For `existing` at least one supported file was read. Check `partial` separately. A creation plan describes how to define success, install independently, restart and review. Static analysis creates no project, runs no host and cannot establish correctness.
- The two illustrative topics cover allocation and filtering with pagination. For `allocation` compare `instant`, `hold` and `queue` on reversed approval order, expiration or cancellation and reapplication using `reverse`, `expiry` and `cancel`. All three assume cancellation and adjacent times without a buffer. For `filters` use `page` or `clear` to compare explicit `applied` and immediate `live` updates. `--path` chooses the example to display. Adopting an option includes its complete set of checks. Inspect the details with `--json`.
- In the workbench, step through the example, switch options, write your own rule or postpone. To customize from the CLI, save the following as a separate JSON file and use `--choice FILE` in place of `--rule` and `--path`. Use two distinct actions and a single line of up to 600 characters per field. Review all retained checks for conflicts with excerpts, limits or your custom rule.

```json
{
  "topic": "allocation",
  "path": "reverse",
  "option": "custom",
  "custom": {
    "when": "Two people apply for the last seat in the same batch",
    "expect": "Reserve neither and ask both to choose again",
    "protectWhen": "Only one person applies for the free seat",
    "protectExpect": "Confirm the seat for that person"
  }
}
```

Leaving a suggested question open blocks automated delivery and acceptance. If unrelated, dismiss it in the page or use `--rule skip`. Dismissal applies only to the question. Review ordinary proposed checks separately. Checks starting with `rule-` are replaced or removed together with the choice. Recognition uses text clues and can miss constraints. Include membership, delegation rights and time zone decisions in the restrictions. Recheck retained rules and checks when revising a document. Revising saved work creates a new revision requiring fresh delivery and evidence.

## Give two people the same decision

After reviewing `rooms.json`, start work. The workbench also supports preview and copy.

```sh
clinx start rooms --file rooms.json --request open-rooms
clinx handoff rooms --as builder
clinx handoff rooms --as reviewer --json
```

Use the builder handoff before delivery. Fetch the reviewer handoff again after delivery for a different operator. Both see the goal, restrictions, current rule, checks and verification conditions. Each handoff identifies the work, revision, event, observation window and candidate. `--json` includes a digest. A handoff sends no messages, starts no host and grants no permissions. Provide the actual files, synthetic identities and instructions through an authorized channel. Review the version and free text before sharing. Fields resembling private paths or credentials are omitted in full, but detection can miss cases. Standard handoffs exclude feedback bodies, votes and unselected options. Report missing material and unknown outcomes separately.

## Decide what counts

Use `schemas/Goal.json` and `schemas/Command.json` to see the input fields. Runtime checks also validate cross-references, permissions and state transitions. Each criterion names an operation and observable expectation. Choose required, protected or exploratory status. Every combination lists its exact checks, environment, consumer and data. A check can be required in several combinations. Start with at least one mandatory check. Limits are 80 checks, 32 combinations and 256 selected cells.

Choose `review` for an experience judgment and `automated` for an independent tool. Automation must use a supported observer. A raw `record` command sent via `clinx apply` only attaches a note. Use the workspace or `clinx manual` to record a personal observation. An empty `loaded` list establishes no component identity. An explicitly inconsistent list is excluded. Personal results are self-reviewed. Team work requires a separate reviewer and disallows the executor as independent verifier.

## Hand over a build for team review

Suppose project `shelf` already has work `route-1`. Combination `test` includes a manual check `rows` for the district shown on page two. Substitute the real IDs. Each person uses their own [team connection](team.md), private directory and unused filenames. Use a fresh request ID for each new action.

### Executor

After the build, set `ROOT` to the checkout and list the actual inputs and outputs in [build.json](probes.md). Read the current work and inspect the captured manifest.

```sh
clinx show route-1 --project shelf --json > before.json
clinx capture --root "$ROOT" --file build.json --json > candidate.json
```

Once you have checked the goal, revision and candidate, prepare the handoff.

```sh
clinx prepare --from before.json --request route-build-1 --deliver candidate.json --json > delivery.json
```

`prepare` reads local files without contacting the service or submitting anything. It copies the project, work ID, sequence and applicable version and evidence fields from your reviewed result. Inspect the resulting `{project, via, command}`. Check for `shelf`, `apply`, and a `deliver` command with the manifest you intend to share.

```sh
clinx apply --file delivery.json --project shelf --json
```

This records the manifest without transferring source or build files. For a matching component file, follow the [team file handoff](team.md#send-a-component-file-for-review) or provide separate access to the actual version. The [clinx deliver](delivery.md) command runs an automated delivery in a personal workspace.

### Reviewer

Use `clinx show route-1 --project shelf --json > current.json`. Inspect the candidate, check, consumer and data. Try the exact operation on that version. At observation time, run this local example in a terminal. It prompts for your own findings and writes one `Observation` with a Unix millisecond timestamp and a SHA-256 reference.

```sh
node --input-type=module -e '
import { createInterface } from "node:readline/promises"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
const io = createInterface({ input: process.stdin, output: process.stdout })
const row = { combination: "test", check: "rows", observedAt: Date.now(), loaded: [] }
row.route = await io.question("Where did you check? ")
row.actual = await io.question("What did you see? ")
row.outcome = await io.question("pass / fail / unknown? ")
io.close()
row.reference = createHash("sha256").update(JSON.stringify(row)).digest("hex")
writeFileSync("observation.json", JSON.stringify(row), { flag: "wx", mode: 0o600 })
'
```

The example leaves `loaded` empty. If you verified that the browser opened the exact, unchanged local file `received.html` as the sole component `web`, insert the following before `row.reference = …` in the script above. Use the actual ID and file. This computes the SHA-256 of the file you exercised while `reference` identifies the observation.

```js
import { readFileSync } from 'node:fs';
row.loaded = [
  {
    id: 'web',
    artifact: createHash('sha256').update(readFileSync('./received.html')).digest('hex'),
  },
];
```

Each entry uses `id` for the component and `artifact` for the actual file digest (64 lowercase hexadecimal characters). Use `id` even when the download receipt calls the field `component`. A download or a manifest alone cannot establish what the consumer loaded. If no identity was verified, leave `loaded: []`. If you verified only part of a build or found a different version, report what you observed. A nonempty list must match the full candidate with each ID once. A partial, duplicate or mismatched list is retained and excluded as `wrong-components`. Never fill gaps from the expected manifest or erase mismatches to get a pass.

Individual observations in `clinx manual` can declare `operator` as `human`, `agent` or `assisted` for a person, AI or both working together. Omit it when unspecified. Only reviews can carry this field. The declaration is part of the evidence and the retest record. It does not change the submitting principal, permissions, review method or confer acceptance. It cannot establish independent human sign-off.

A subjective review can describe an experience without establishing which bytes were loaded. In the same check, combination and window, an explicit build mismatch continues to block a pass even after the mismatched observation expires or its author loses access. To resolve it, provide a still applicable observation identifying every current component. Both its event number and observation time must be later. Feedback with a captured scene also requires a complete matching build, including the original component ID. A later review without component identity cannot replace the matching observation.

Check the observation. Prepare the recording from the same result.

```sh
clinx prepare --from current.json --request route-check-1 --manual observation.json --json > checked.json
```

Inspect `project`, `via` (`manual`), the target version, window and recorded details. Submit only your own observation, then read the updated result.

```sh
clinx manual --file checked.json --project shelf --json
clinx show route-1 --project shelf --json
```

`ready: true` means mandatory checks passed. Open feedback or missing decisions can still prevent acceptance. Check `accepted` and `action`. If a write reply is lost, check the original ID as the same actor, e.g. `clinx receipt route-check-1 --project shelf --json`. If a stale submission is rejected, read the new result, verify the target and evidence again and prepare a new request. Never update the sequence alone.

### Prepare one action from a reviewed result

Use `clinx prepare --from RESULT.json --request ID` with exactly one option below and `--json`. For each action, save a fresh `clinx show route-1 --project shelf --json` result and review it first. Only `--manual` uses `clinx manual --file PREPARED.json --project shelf`. Submit the other four via `clinx apply --file PREPARED.json --project shelf` after checking the prepared file.

| Option                                     | Your input                                                                                                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--deliver CANDIDATE.json`                 | The candidate from the capture step above                                                                                                                                           |
| `--manual OBSERVATIONS.json`               | One `Observation` or a nonempty array of observations for `review` checks in this window                                                                                            |
| `--feedback ISSUE.json`                    | Only `check`, `combination`, `description` and optional `reproduction`. The service supplies the ID, reporter and version.                                                          |
| `--close ISSUE_ID --event N --reason TEXT` | Replay the steps. Check the passing observation and enter its current `retest.event` and your reason.                                                                               |
| `--review OPINIONS.json`                   | A nonempty array. Specify `combination`, `check`, `stance` (`accept` or `reject`) and `reason` for each decision. Omit `cellEvidence`. Preparation fills it for exploratory checks. |

## Record one visit

When the current result is available and at least two required or protected manual checks in one combination are still unknown, a checker can choose **一起记录体验**. Select one set of conditions if prompted. Enter the actual location once and optionally state who operated the page. Once you enter data the group is locked. For each check select the outcome and describe what you saw, including the reason if uncertain. Leave both fields empty to skip it. A half-filled item prevents the entire submission.

One save records the completed items together against the displayed work, revision, candidate and observation window. They share the save time. The operator is self-reported. The form supplies no loaded component identities. It cannot clear a version mismatch, independently close a report with a captured interaction or accept the work. Use **查看待体验项** for individual checks. Exploratory and automated checks stay separate.

## Deliver and correct

1. Review the candidate file generated from explicit build inputs in [consumer tests](probes.md). Upload its manifest via the work page or submit a `deliver` command via `clinx apply`. New content fixes a new candidate identity. Label and link changes alone do not create new content.
2. Follow the suggested next action. Inspect failures and conflicting or excluded evidence. A restart opens a new observation window for the same content with an explicit reason. It cannot silently carry the old acceptance forward. If the preview expired, prepare the same build in its original tool. Choose **重新准备预览** under **工作信息与更多操作**. A reviewer or verifier allowed to restart can change or remove the address with a reason. This starts a new window. Clinx does not start a service or follow the link for you. Check the loaded version at the new address.
3. Each item starts undecided. Choose accept or request changes and give a reason for every item you want to submit. An undecided item stays out of the submission. It does not change earlier decisions. To pause, select **暂存依据并关闭**. Only reasons stay in memory for this open work detail. Leaving or reloading the page discards them. Restoration checks access, version and evidence again. Choose the opinions again after restoring. A single request either records all selected opinions or none. Opinions include the current evidence digest. Passing checks cannot decide on behalf of a person. Acceptance expires when supporting observations cease to apply.
4. File feedback on an exact check and combination. Verify a fresh observation captured after the report, then let its reporter or authorized reviewer confirm resolution. Explicit withdrawal retains the reason and does not claim the issue was fixed. Outstanding feedback blocks changing its meaning or removing its scope.
5. Read history in pages of 50, following the next cursor. Result lookup uses exact scope, revision, candidate and window. Above 2,048 observations per window the summary is incomplete. Review history and recover the full context, then open a new justified window if appropriate. Incompleteness never counts as success. The summary keeps at most 2,048 observations from the first 2,049 and, on overflow, up to 2,047 additional observations at the end. Applicable failures, conflicting passes and build mismatches have priority. A check with no known failure stays unknown while coverage is incomplete.

For JSON callers, an optional `preview` on `restart` replaces the entry with a credential-free HTTPS URL or a local HTTP URL without a query or fragment. Set it to `null` to remove the entry. Omission keeps the prior setting. When `work.previewUpdate` exists, use its `url` even when null. Its `by` and `event` identify the change. The original `content.preview` remains in the delivery. A new delivery or a revised goal clears the override. The workspace rechecks expiring evidence. If it cannot confirm a result, check the current work before acting.

An exploratory check can receive an opinion without counting toward acceptance. If its observations change or expire, the previous opinion stays in history. That change alone leaves decisions on mandatory checks and other combinations intact. The workspace handles this automatically. When writing a `review` command directly without `prepare`, use the current `evidence` from `clinx show route-1 --json`. For each exploratory opinion, also copy `cellEvidence` from the matching `cells` entry for that combination and check. Omit this field for mandatory checks. Exploratory opinions recorded without it remain in history only.

If an observation has an unresolved reservation, check the original operation and effects. A verifier or project owner may reconcile the precise operation after confirming it has stopped. A new verification window starts with no automatic replay. Archive pauses ordinary work changes. Reopening does not create fresh evidence or renew a revoked authority.

You can still submit a raw `Command` via `clinx apply --file command.json`, or a raw `record` via `clinx manual --file record.json` for manual observations. Include `--project shelf` for that team. On a newly opened item at sequence 1, an archive command is

```json
{
  "type": "archive",
  "work": "route-1",
  "expected": 1,
  "requestId": "archive-1",
  "reason": "Deferred pending new requirements"
}
```

List pagination uses a live ordering. Refresh if other writers move work between pages. Individual result pages are read in consistent transactions. A read does not reserve a future decision. Writes check the version again.

## Reproduce and confirm a reported problem

On the affected check, choose **反馈问题**. For a repeatable report, add the starting state, steps in order and actual result. Review these with the expected result and consumer conditions before submitting. Use non-sensitive examples. Contributors with read access to this work can see submitted reports in its history. To request a local repair, [select the reports to share and review the outgoing text](delivery.md#repair-a-reported-problem).

For a JSON `feedback` command, include the check, combination and description in `issue`. Its optional `reproduction` object has this shape.

```json
{
  "before": "The departures list and details both show South Station.",
  "steps": ["Select North Station", "Open the first departure"],
  "after": "The list shows North Station. The details still show South Station."
}
```

Use one trimmed, nonempty line for each value. The limit is 600 UTF-16 code units per state and 240 per step, with 1–8 steps. Preserve the original report when preparing a correction.

1. On the current candidate, repeat the steps with the same consumer and data. Capture a fresh observation for the same check and combination. A matching automated check may cover only part of the steps. Confirm the actual behavior yourself.
2. Inspect `issues` in `clinx show route-1 --json`. Only `retest.state` equal to `ready` offers a confirmation. In the matching `cells` entry, inspect `facts[retest.factIndex]` using that same response. The index starts at zero and is local to the response. A pending operation, incomplete evidence, expiry or contradictory results can prevent confirmation.
3. The reporter or authorized reviewer may confirm with a reason, subject to independent review rules. For structured reports, explicitly acknowledge the replay in the workspace. When writing a raw `close` command, include `issueId`, `reason`, current `evidence` and the current work, sequence, revision, candidate and window binding. Copy exactly `event` and `finding` from the reviewed `retest` into `confirmed`. This field is required for a structured report. If the version or observation changes, review again. A recorded confirmation is a human statement. Review acceptance separately.

After confirmation, use **查看当时的复验** or `clinx show route-1 --feedback ISSUE_ID --json`. Replace `ISSUE_ID` with the report ID. This read-only view links the original scope and report to the exact observation and closing receipt. Later changes to a check with the same ID do not change that view. Open and withdrawn reports have no verified closure. A historical observation may have expired or lost its authority for new decisions.
