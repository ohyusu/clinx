# Review a delivery and report problems in the browser

[简体中文](../zh-CN/local-review.md)

For the workspace and task **Team collaboration** pages, see [the team workflow](team-workflow.md).
`workbench` enables explicit team operations; `review` requires `--allow-team-writes`,
with independent task and feedback write capabilities when those records are changed.

Use the optional local interface to explicitly delegate local engineering work, inspect
recorded results or report observations without editing JSON. An agent can prepare the task from real
requirements and project facts, or a person can record a requirement through the opt-in editor. The interface reuses the same task, receipts,
observations and feedback history as the CLI.

## Open the workbench

If a current requirement file is missing but task-associated local history remains,
the requirement list shows **Needs recovery** with inspectable record locations.
It does not present the workspace as empty or restore a title, scope, progress or
permission from an older record. Discovery checks bounded metadata samples from
known archive locations; it does not verify all attachments or current applicability.
Damaged records and unreadable archive locations remain visible as read issues.
Review the original requirement and retained history before establishing a current
version. Choose **Review and recover** to read historical summaries, then provide
the current original request or PRD link. If project configuration is missing,
the setup page returns to this same requirement and retains the tab's draft.
Explicitly saving creates a `design` / `needs-review` intake with the same task ID;
it does not copy old permissions, decisions, acceptance or project locations.
Earlier checkpoints remain in place but do not become current progress or owners.
New progress continues after their saved sequence boundary. The recovery submission
is archived before publication; an unknown save is inspected without replay. Only
an explicitly bound refusal before recording unlocks the draft for a fresh review.
Starting AI work remains a separate explicit action. A notes-only task
without matching saved history is not classified as a lost CLI contract.

```sh
clinx workbench --locale en
```

The product home uses Simplified Chinese. For the workbench described below, open
the printed private URL first, then visit `/legacy` in the same tab. With `--locale en`,
the workbench and task tools use English labels. Saved text stays in its original language.

On return, **My work** puts the saved work list, search and filters first. It reads current
summaries for at most the first 12 entries in the current list and highlights up to three
that need a reply, a state check, a change or review. The highlights cover only that read
range; other work remains available in the list and search.

Choose **New work** to expand the natural-language composer on this page; the `#new` link
opens the same composer. Describe the desired result and choose **Create work**.
**Materials and scope** opens the advanced form when you need to select scope or add
details before **Save and prepare delivery**. After saving, the same task opens its preparation
for connection and scope review; starting Codex still requires an explicit **Start delivery**.

If project setup is absent, the next action retains the original text and its draft identity
in this tab before opening **Connect projects**. Select existing directories and files,
review the preview and save; confirmed setup returns automatically to that exact draft.
Setup alone does not create a task. If browser storage is unavailable, the page keeps the
text visible and does not navigate. A preceding unconfirmed save is first inspected under
its original task ID and is never resent automatically. Confirming the complete saved
requirement clears the draft and opens that task. If reading has not confirmed the save
and the page offers a retry, explicitly retry the original ID, text, scope and configuration
version. An initial save explicitly refused before writing because the configuration changed
retains the draft for a fresh configuration review. Once explicitly saved, the original text
stays with the task and begins as design work needing review.

The sidebar provides **My work**, **Team**, **Projects** and **Settings**. Within a requirement,
**Current work** is the main entry. The work title and sidebar use the current work summary
to retain the original request, waiting operation or selected result. Reading or following
this entry does not start work. **Details and tools** keeps supporting work and result
records, **Brief and materials**, **Team collaboration**, scenarios, acceptance and evidence
available when needed.

This command is an explicit local editing profile. Requirements, plans, scenarios,
feedback, project setup and source changes, check definitions and observation attachments
use the existing UI previews, conflict checks and recovery records. Startup and navigation
do not create configuration, edit files, execute project commands or start AI work.

Project setup presents one primary action for the current stage: review the chosen scope,
then save and continue. After saving, it replaces the disabled editor with the return to
the retained draft, or the new-requirement action when no draft was supplied. The AI page
keeps the current request visible and emphasizes its applicable next action. Other AI tools
and connection diagnostics remain available in details.

The work preparation view distinguishes a Codex executable found on the
workbench's PATH from an actual connected host. When an installed Codex can be connected,
**Connect Codex and continue** stays in this view; success rereads the same retained request
and delivery selection. If the connection succeeds but rereading work fails, choose
**Read this work again** to inspect that request. If no executable is found, installation
guidance and a fresh discovery check remain
available through the connection diagnostics, without an enabled local-start button.
An executable being present does not establish sign-in or API compatibility.
Authentication stays in Codex, and an unknown prior connection attempt must be inspected
before another attempt. Connection diagnostics and settings remain available when needed.
Connecting does not start delivery; review the preparation and explicitly start it.
This guide does not treat copying context as executed work or accepted delivery.

Project check execution is a separate choice:

```sh
clinx workbench --allow-checks --locale en
```

Even when enabled, select and review a check plan before starting it. Commands inherit the
current OS permissions. To use an existing native Codex endpoint, add
`--codex-socket /absolute/private/host.sock`. This enables session lookup, explicit creation
and reviewed turns on that endpoint without starting a host or choosing its permissions.
Without an endpoint, use prepared context in your existing AI tool. Native compatibility
and recovery limits are described in the browser-session section below.

`clinx review` retains its read-only default and individual capability switches. Both
entrypoints use the same workspace data and server; no migration is needed. `workbench`
opens the workspace list and accepts no task ID or per-capability review switches. JSON
startup includes `mode: "workbench"`, the effective capability booleans and `ownsCodexHost`.
Ctrl+C ends the local owner, closes its HTTP interfaces, cancels its owned checks and detaches
its native-goal observer. A goal on an independently managed host is not paused by detaching.
A temporary Codex process started by this workbench is also terminated, which can interrupt
its native work. **Stop delivery** explicitly targets that delivery's goal and current turn,
including on an external endpoint; its request is not confirmation that the work stopped.
The URL is private, local access, not authenticated team hosting.

Existing requirements open as a readable summary. Use **Edit requirement** only when
something changes; project paths, task identity and other configuration stay in details.
Viewing a recorded blocker opens its known blockers and next step immediately, without
opening the progress editor or asking for an update. Use **The situation changed, update
progress** when there is new information to record. AI proposal cards also start as read
views; **Adjust this item** opens only that item's editor. A valid suggestion can be
adopted without changing its fields.

On refresh, the homepage reads the saved task and latest progress separately from
source and evidence checks. It can show the recorded blockers and next step while
those checks are still running, or retain those notes when current-source reading
fails. These are freshly read saved records, labeled as historical; they do not
establish current readiness or acceptance. The saved-record reader does not need a
working project configuration and does not scan source files or resolve material.
An unreadable latest note stays a gap rather than falling back to an older healthy
note. **Continue investigating** opens the existing AI preparation route and reads
its current context again. Opening the page does not send work or update progress.

## Explicitly start local engineering delivery

After project and native-host setup, provide the PRD as original text or a link, with
optional supporting material. **Save and prepare delivery** saves that original request
and opens preparation for the same task. Preparation reads local scope and context; it
does not create a native session, fetch the link or start AI work. The agent must read
referenced originals through available, authorized tools. A saved URL alone is not evidence
that its content was read.

Review the selected projects and engineering scope, then choose **Start delivery** once.
This action records the mandate, creates a new dedicated native thread and checks the
actual permissions returned by the host before submitting its goal. You do not need to
create or select a working session first. The host must support the experimental Goal
and paginated-history APIs and permit persistent session creation. Its effective policy
must already allow the authorized local engineering work; clinx does not upgrade a
read-only policy or change the host's authentication. A capability or policy failure
stays visible and does not fall back to an unreviewed turn.

Starting changes a design task to implementation mode while preserving the original
request, its review state, custom scope, constraints and recorded business decisions.
Only the automatic clarification scope from plain-language intake is replaced with
delivery of that original request. This declaration does not certify the requirement
or accept its results. Diagnosis and review tasks need an explicit scope revision first.
**Let AI understand this requirement** remains a separate route for understanding work.

### One start, native continuous work

New deliveries use a persistent native Goal. The host advances through its own engineering
turns until the goal completes, requires necessary intervention, reaches a host constraint
or the user stops it. clinx adds **no fixed time limit, turn count or default token budget**
to this route. A token budget is optional and uses the host's own semantics. Existing
host-configured budgets and execution permissions still apply; a token budget is not a
clinx wall-clock deadline or a guarantee of a particular cost.

The complete original handoff is retained with this delivery. The short native objective
points to its exact path and digest, so a long PRD is not truncated to fit the native goal.
The host receives one initial goal submission; clinx does not manufacture another turn
when the previous turn ends. Investigation, implementation, relevant authorized checks,
repair and summarization remain the agent's engineering work within the declared scope.

The work page keeps the same delivery identity and the actual native thread and turns.
An active goal means the host retains an unfinished objective. The interface reports
active execution only when the connected thread is observed running without a pending
approval or user question. A saved active goal on an idle or unloaded thread is not
presented as proof that work is advancing.

### Answer necessary questions and review exact results

Supported native questions and individual command or file-change approvals appear on
the operation that requested them. An explicit answer goes to that exact live request.
The workbench does not preselect business answers, grant wider session permissions or
repeat a reply whose outcome is unconfirmed. After a connection is lost, saved request
IDs do not recreate the host's pending request. If the host reports waiting but no live
request is available here, handle it in the native client.

Native completion leads to **review the actual results**. It does not establish passing
checks, a working deployed version or business acceptance. The results page reads the
retained native turns and their complete final answers. Answers are rendered as readable
Markdown, with the original text available in details as plain text. Selected observations
and candidates keep their exact IDs and digests; a newer item does not replace a missing
one. Incomplete output, unsupported reports and changed originals remain visible gaps.
History pagination and display-read budgets bound inspection only; they do not stop
native execution after a number of turns.

### Improve the same requirement from result feedback

Describe the problem beside the exact result. When the original native Goal is confirmed
complete, its thread is inactive and the result's provenance can be verified, choose
**Continue editing**. This saves the feedback first; a confirmed save opens a read-only
preparation preview for a new native delivery under the same task, with that exact result
and saved feedback attached. The original requirement travels with it, so you do not need
to restate the request. Review the preview, then explicitly choose **Start delivery** once.
**Save feedback only** keeps the opinion without opening preparation.

The continuation retains an immutable binding to the original delivery and request,
native request and goal identity, and the feedback's exact ID, sequence and digest.
The workbench rechecks those references and current scope before the new start; it never
chooses a different problem or result by recency. Saving feedback, following the link or
preparing the work does not start a Goal or reactivate the completed one. The new delivery
has no default time, turn or token cap.

If saving is unconfirmed or you later recover the submission, inspect the original record
in place. Recovery is read-only and does not navigate to preparation or replay the save
automatically. Once the saved feedback and its origin are confirmed, the available
**Continue editing** link lets you explicitly return to its exact preparation. If native
provenance is incomplete, the old Goal remains unknown or its thread is still active,
retain and inspect the feedback without claiming that a repair can safely start.
Saving a problem does not prove it has been reproduced, repaired or accepted.

### Read, stop and reopen

| Action                            | Effect                                                                                                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Open or refresh the delivery page | Read the retained request, state and results; do not submit or resume work.                                                                                                                      |
| Explicitly observe native work    | Read the exact thread, goal and native history through the original private socket identity; retain the observation without setting a goal, resuming a thread or replying to requests.           |
| **Stop delivery**                 | Pause future native goal continuation, then request interruption of the exact current turn. Report stopped only after the goal and thread state confirm it; otherwise retain an unresolved stop. |

A lost start acknowledgement is inspected against the dedicated thread. It is never an
instruction to submit the same goal again. A changed endpoint, conflicting identity,
missing archive or unknown effect blocks automatic replacement or replay. Existing
unresolved native work must be accounted for before another delivery can replace it.
A stop request cannot by itself prove that all external effects have ceased.

While the local observer is alive, it also checks the saved authorization, workspace
configuration and engineering scope. Withdrawal or changed scope requests a stop; ordinary
source edits and check output do not revoke the mandate. This monitoring is not an atomic
permission fence over the host's tools. The host enforces its actual permissions, including
when the local observer is offline. The mandate adds no deployment, publication,
production/business-write, shared-configuration or device authority. The workbench's
separate local check runner still requires its own enabled capability and reviewed plan.

A native goal belongs to its host. Closing the browser or detaching this observer does
not pause work on an independently managed host. Whether it continues across client or
host restarts depends on that host's persistence, daemon and recovery support. A temporary
Codex process started by this workbench is stopped when its owner exits, so that mode
does not provide an always-running daemon. Reopening clinx reads retained state and can
explicitly observe the original endpoint; it does not load an unloaded thread, resume
the goal or recreate old approval requests. Protocol support and a successful connection
do not establish authenticated model access or a verified end-to-end delivery.

### Review one exact native request

A native Goal reply carries the displayed request's `basisDigest` as well as the delivery
request digest, request ID and turn. A reused ID with changed parameters or method needs
a new review; the service refuses a stale basis. The local decision and its continuation
intent are saved together as one immutable record, then a separate durable local dispatch
claim precedes any attempted reply. Authority, endpoint and original record checks are
repeated before sending.

The retained `replyHistory` is bounded historical metadata, including after disconnect.
A saved decision without a retained dispatch attempt is not evidence that the native host
received it. A local claim or send attempt is not a native acknowledgement, native claim,
execution or acceptance. Unknown outcomes are never automatically replayed; inspect the
original native request and, where necessary, continue manually in that native host.
Private question answers are not retained, including their digest. Existing older reply
records remain unconfirmed historical attempts.

### Existing version 1 deliveries retain their original mandate

Earlier version 1 requests retain their saved bounded policy: at most three turns sharing
a twenty-minute window when continuation was authorized, or one turn when no continuation
policy was saved. Reading or reopening them never upgrades that authorization. Their
complete, matching progress reports can drive only the successors allowed by the
original live owner, remaining budget and unchanged task, source and permission bindings.

Historical progress versions 2 and 3 can still retain typed business questions and saved
answers. **Save decisions and continue** can advance an eligible live version 1 owner
only within its original policy. **Save decisions** after cancellation, expiry or owner
loss preserves the answers without resuming execution. An unknown save is read back,
not resent; the original PRD and previous answers remain intact.

A new explicitly reviewed start uses the continuous native Goal route above; it does not
extend the old deadline, rewrite earlier results or take over unknown work. Ordinary copied
handoffs and separately prepared native turns do not inherit a saved delivery mandate.
Real consumer verification, version-correct experience and business acceptance remain
separate evidence requirements for both forms of delivery.

### Select actual results from a confirmed native turn

A continuous delivery's complete final answer can include a `clinx-goal-results` report:
`version: 1`, `kind: "clinx-goal-results"`, its exact `taskId` and `delivery`, a `summary`,
`results: [{id, sha256}]` and optional `candidates` references. Observation and candidate
lists each allow at most eight unique IDs. The model does not invent its native turn identity:
the reader derives the thread, goal identity, turn, message and original-byte digest from
the retained native response. Selection requires that exact turn to be completed, have
full items and an explicit null error, and contain one complete final answer. A running
or incomplete turn remains available to inspect without becoming a confirmed report.

The agent uses `clinx evidence attach TASK --file FILE --json` to archive actual observations
under its existing authority. `--file` is relative to the invoking directory, not `--root`.
The response provides `record.id` and `recordSha256`, which hashes the exact published
`record.json` bytes. Only those returned references belong in `results`. An uncertain archive
write is inspected rather than repeated. Historical version 1 deliveries with version 2 or
3 progress retain their original report shape and registered-round checks.

The selected delivery's results page reads its actual native turns and exact referenced
observations. It separately checks metadata, archived artifact integrity and current local
input binding. Missing, rewritten or unreadable originals remain gaps, with no substitution
by recency. Overview refresh does not repeatedly read artifact bytes. These checks use
bounded reads and detect changed inputs; they are not an atomic filesystem snapshot.

For intact observations whose local inputs still match, **Open recorded preview** opens
the recorded HTTP(S) `experience` URL. That explicit link does not probe availability or
confirm the deployed build. **Review result and feedback** keeps the exact observation ID
and digest, enforces current feedback permissions and rejects replaced metadata. Ordinary
reports and logs remain inspectable material, with no invented preview URL. Opening a link
does not start work, submit feedback, deploy or accept delivery.

A selected observation is the agent's reference to historical material. It does not prove
that this turn produced the material or that the requirement has been satisfied. Candidate
registration below can retain an explicit producer relationship; runtime verification and
business acceptance still require their own evidence.

## Experience a selected candidate and report a problem

For native Goal work, read the producer with
`clinx candidate producer TASK --delivery DELIVERY_ID [--turn NATIVE_TURN_ID] --json`.
`--delivery` and the ordinary-work `--record OPERATION` option are mutually exclusive.
Without `--turn`, the native archive must contain exactly one confirmed `inProgress` turn;
the command never guesses by timestamp. An explicit turn selects its exact retained snapshot.
An in-progress producer records attribution, not completion or acceptance.

The agent or build adapter then uses `clinx candidate add TASK --file FILE --json` to
register components, declared build inputs, original artifacts and preview, download or
device entries. A later completed turn of the same native goal can select that exact
candidate. Registration does not require acceptance conditions or technical fields from
the person reviewing delivery. Registration-time local inputs are separate from declared
build inputs; an external producer remains labelled explicitly.
Without a selected work record, the results page lists saved candidate declarations by title,
components, registration time and producer. When no exact candidate is selected, this list starts
expanded. Choosing a result carries its exact ID and digest into the existing original-artifact check.
The list checks only the saved manifest and request; original integrity, runtime availability and
business acceptance remain unchecked. A failed explicit selection stays unavailable rather than being
replaced by another result. A work-linked view does not enumerate unrelated candidate history.

This navigation inspects at most 32 directory entries, with a shared 1 MiB metadata-read budget and
a 256 KiB limit per file. Failed reads also consume their reserved allowance. Truncation and unreadable
records are disclosed. There is currently no pagination: the list does not guarantee complete history,
and omitted results still require their exact reference. Listing or selecting history does not execute
work or automatically choose the newest result.

Version 3 delivery progress can pin `candidates: [{id, digest, observations?: [{id, digest}]}]`.
The results page resolves only an intact completed reply and its registered delivery rounds, or an
explicit candidate and digest. It never substitutes a newer candidate by timestamp. Version 1 and 2
reports retain their existing shapes. The page places these results before engineering check details;
open the relevant component and describe any problem beside it. The feedback automatically carries the
candidate, component and selected observation, and derives repair context from the original work.

`clinx candidate observe TASK --file FILE --json` imports an existing versioned HTTP capture and explicit
selectors. It compares captured response bytes or reported immutable identities, component instances,
and entry routing. Readers make no network request. A local capture is not authenticated platform truth.
Matching describes the captured interval; freshness is at most 300 seconds, after which the current
relation becomes unknown while the intact historical relation remains. A mismatch or missing observation
does not hide an intact candidate's recorded entry. Changed working source does not erase old artifacts.

The main workbench lists a bounded set of archived observations for the exact selected candidate and
digest. It does not choose the newest observation automatically. Select the relevant observation to
see its historical relation and associate feedback with that original record and an observed component.
An unavailable or mismatched explicit selection is not replaced; read it again or explicitly clear it
before giving unbound feedback. Drafts for different observations are independent. Exact observation
links remain readable even when the history index is incomplete. An entry is the recorded address,
not proof that the same version is running now. Reading this view does not probe the entry or accept
the result.

The detailed review results page clears the current matching status when that exact window expires,
and checks it again when a background tab or restored page becomes active. Refreshing does
not renew the window. Missing or inconsistent time boundaries remain unknown. Expiry changes
the status only: the recorded entry, original evidence and any feedback being written stay
available. This display update neither probes the entry nor creates a new runtime observation.

The candidate index and `candidate observations` command support exact `--record UUID` recovery.
Repeated saves are idempotent only for identical input and intact originals; partial or conflicting writes
remain unknown. HTTP archive writes use the existing attachment capability. Feedback can be recorded
without a usable AI connection; repair still requires the original implementation context and current
authority. Opening an entry, recording a capture or completing a repair does not accept the result or
close the problem. Browser layout and actual platform/consumer behavior need separate validation.

## Start once for understanding and investigation

An initial requirement preview defaults to **Understand and investigate** when the existing native
session has read-only permissions; a single turn remains available. After the user reviews that same
preview and explicitly starts, the system reads its exact final proposal, captures its original
questions, starts the first investigation, and continues through the existing bounded investigation
when needed. Saving a requirement, opening a page and reading progress never start work. If the
existing policy is ineligible, the single-turn path remains; permissions are not changed for the user.

The whole inquiry permits at most six AI turns, sixteen trusted local reads and 2 MiB of captured
content, with a fifteen-minute window for further advancement. The first two turns and subsequent
investigation share the deadline; reaching it prevents successor dispatch without automatically
interrupting an already submitted turn. Later native policies must match the original preview. The page prioritizes overall progress,
requests needing attention and exact result links, with original records available on demand.
Permissions are answered on their corresponding native turn. Business answers are never prefilled,
and independent investigation can continue.

Refreshing reads the original identity without resending. Stopping immediately prevents subsequent
native dispatch but does not automatically interrupt an already submitted turn. Pages can recover
within the same host process; after process exit, archives are read-only and unknown operations are
not adopted. Ambiguous archives require the original identity rather than a timestamp-based guess.
Missing, changed or uncertain records remain explicit and are not automatically retried.

The homepage and work history show the same inquiry as one piece of work, including its
combined usage and exact result. Its initial turns and subsequent investigation appear in
expandable history only when their saved request identities match. Unrelated, unreadable
or mismatched operations remain visible separately. A completed inquiry does not hide
changed inputs, unresolved feedback, independent investigation or a current blocking step.
Reading failures retain the last known inquiry identity with a separate failure notice;
they do not establish that work is still running. A stage reserved for future dispatch
does not link to a native operation until its request is available.

When AI work opens or reloads, it first restores current progress and result links rather
than showing preparation controls while the state is unknown. If reading fails, the page
keeps saved work and drafts and offers a read-only refresh. Neither refresh nor history
navigation restarts work or answers permissions.

This understanding-only route ends at requirement understanding and investigation. A proposal without questions,
or a report needing no further technical investigation, proceeds to review. Neither automatically
adopts requirements, implements code, runs project checks, deploys or completes business acceptance.
The existing manual investigation entry remains available.

## Review AI requirement understanding without copying fields

**Let AI understand this requirement** on the requirement page opens a separate
understanding preview with `purpose: "requirement"` and contract focus. This remains
available when you want to review understanding before choosing engineering work.
Preparation and navigation do not dispatch work. The existing native preview, explicit send and host permissions still apply.

The request asks for one complete `clinx-requirement-proposal` final answer, based on the
original intake, declared material, current implementation and exactly recorded decisions.
It supplies material hashes and decision references for the agent; a person does not copy
them into fields. The AI is instructed not to change code, declarations, mode, permissions
or business decisions, and not to run checks or deployment. This is a work constraint,
not an enforced sandbox.

After a completed browser-native turn, open **Review requirement understanding** to read
that exact result on the requirement page. **Earlier understanding** provides bounded
history for explicit selection; it does not select the newest proposal automatically.
Only an intact, completed operation with one complete final answer can supply this view.
Copied or terminal replies are not imported into this structured adoption path.

The readable proposal shows intended behavior, scope, preserved behavior, exclusions and
any proposed verification or scenarios. Source status, original output and changes from
the saved requirement expand on demand. Reading and previewing work without task-write
permission; **Adopt this understanding** requires `--allow-task-writes` or the workbench
editing profile. Unfinished manual edits remain intact and block adoption.

Any remaining proposal questions prevent adoption in this version. **Continue investigating**
captures the exact requirement-proposal operation, digest and ordered questions, then
prepares the investigation route. These questions are system work, not a form for the user.
Only actual business decisions require explicit answers. When the investigation has no
remaining system gaps, its next action prepares an updated requirement proposal with that
exact operation and report digest; fact-only reports can use this route too. Still-open
follow-up, access, conflict or citation issues continue investigation first. A report is
historical evidence: its current citation bytes are checked, no ancestor or latest report is
guessed, and an unsaved AI recommendation never becomes a human answer.

**Adopt this understanding** records the supported title, outcome, scope, invariants and
non-goals, plus optional verification/scenario declarations, in one task revision. Omitted
optional sections retain their previous declarations; an explicit empty scenario list
removes that declaration. The original intake text is preserved and its state becomes
`reviewed`. Mode, authority, source scope, context, recorded decisions and work items are
preserved. It does not implement, execute, deploy or accept the requirement. This explicit
adoption is a declaration workflow, not autonomous PRD-to-delivery execution. Its next action,
**Prepare delivery from this requirement**, opens the explicit local engineering route above;
adoption itself does not start it.

Source changes, unavailable references, mismatched saved decisions or concurrent task
edits prevent use of an old preview. A URL-only intake must be supported by a current file
citation to declared requirement material; hashing the URL or citing code does not prove
the PRD was read. Hash equality establishes local byte coherence, not correct meaning.

The page retains the exact submission identity before saving. On an uncertain response,
**Check the original submission** only reads that submission; it does not resend or choose
a newer proposal. A revision file alone does not prove the contract was updated. Missing,
changed and unavailable results remain explicit, and same-identity/different-content
requests are rejected. Recovery relies on retained local records and this tab's session
storage; it is not cross-browser task orchestration. Reopening an adopted proposal uses the current
contract’s exact adoption reference to read its saved revision. A matching saved record
restores the adopted state without another write; historical source bytes are not relabeled
as current engineering evidence.

## Investigate before asking the user

A proposal's questions are investigation input, not a required user questionnaire.
Choose **Let AI investigate first** beside its questions, including a historical,
unadopted suggestion. The workbench retains the exact original reply and question set
without adopting its work items, changing task mode or starting AI. The same action
is available for an explicitly selected adopted suggestion. Original questions are
historical data; their presence does not make them new requirements or prove they
remain unresolved.

The action prepares the ordinary AI work route with an immutable investigation
selection. Saving the original questions does not scan all project inputs or claim current applicability; the current engineering basis is checked when preparing AI work. Native session preparation and sending still use the existing explicit
controls and host permissions. Investigation requests ask for current original
requirements, visual material and engineering facts before requesting a human choice;
they prohibit implementation, deployment, task/progress edits and verification commands
as work instructions, not as a new sandbox. Copy and terminal routes retain the same
selection. Their external replies currently remain in the original AI tool; the local
structured result view requires a complete archived browser-native reply.

A completed investigation places **View investigation results** near its status, before
the retained output. Its original final answer is folded initially and remains available
in full, including truncation notices; polling preserves a reader's expansion and scroll.
The work page does not parse or certify the report.

A completed reply can open **Investigation results**. Only proposed business choices
appear in the human decision section. Remaining investigation, access questions,
source conflicts and other findings with citation gaps appear in a separate compact
system section, without new input fields. Other AI findings are folded. This list
does not mean the system is running or that the user must resolve each item.
Each original question must appear exactly
once in the report. Local citations are checked against selected project boundaries,
context exclusions and current bytes within bounded read budgets; a matching hash
does not verify the AI's explanation or the business outcome. Source-relative paths are recommended for portability; native absolute file paths can also be checked only within their corresponding declared project or coordination root. The reader does not guess another source or rewrite the original reply.

Business choices show options, tradeoffs and an AI recommendation, or one empty number
or short-text field for a missing business value. Inputs and options cannot be mixed
within one decision. No option or value is selected or filled on the user's behalf.
For a value input, the business label is the main question and the input's accessible
name; the full original investigation question stays in the folded basis details.
Numbers retain their type, including zero, and follow the report's declared limits and
integer constraint; nonblank text retains its original characters up to 1024 characters.
Those declarations are AI proposals, not proof of authoritative business rules.
Confirming records only explicitly selected options and supplied values in the existing
task decision history, bound to the original operation and report.
Facts, access requests, conflicts, work items, permissions and acceptance are not adopted.
A changed current context or an unavailable source for a selected decision prevents
saving against the old basis; an unrelated fact citation gap remains visible without
blocking an independent choice. Subsequent ordinary AI work receives the saved task
decisions. Saving does not start a new delegation. An already started, bounded
investigation can continue after the exact answer revision is verified, as described below.

The **Manual continuation (advanced)** details retain **Prepare further investigation** when
further investigation is reported or the current basis changed or is unavailable. This
link opens AI preparation with the same immutable question selection. It does not require
copying identifiers, saving business answers or resending an earlier operation. The link
is absent if its exact selection cannot be verified. Raw read issues remain folded.
For a current report with native investigation available, the bounded delegation below
avoids arranging each subsequent round manually.

When a report explicitly references a previous investigation, the reader checks that
one archive against the same task and immutable question selection. Per-question
details compare classification, wording/options and exact citation declarations;
those differences do not establish progress, new facts or resolved questions.
The reader reuses the existing handoff inspection, without searching for the latest
report or traversing ancestors. An unreadable prior reference stays an explicit
comparison gap. Missing citation checks count as unavailable, not matching evidence.

The next investigation request carries the exact prior report and current citation
states. It asks the agent to follow unresolved evidence to the next authoritative
source, record what it actually inspected and explain the next entry or missing
capability. Existing authorized read-only platform queries are allowed; implementation,
deployment, verification, business calls and state-changing operations remain excluded.
These manual-continuation instructions do not expand permissions or start a scheduler.
The separate bounded delegation requires its own explicit start.

Rapid page changes can leave an earlier read finishing. The overview and investigation
pages retry only the workbench's exact temporary-busy response to a local GET, within
a bounded waiting budget. Earlier saved notes and drafts remain available and clearly
historical while current reads finish. A later refresh stops obsolete retries. If the
budget expires, the page offers a readable refresh action. Saves, native sends,
authentication failures and other read errors are not automatically retried.

An uncertain input creation or choice save retains its exact request in the current
tab. Recovery reads that specific input or the saved decisions before an explicit
retry; it never guesses the latest investigation or resends work automatically.
Closing this tab may lose unsubmitted drafts. Saved input records and task revisions
remain local files; they are not authenticated team approvals or cross-device recovery.

The task overview can link directly to a completed investigation through the existing
asynchronous AI-history read. This checks the intact local report and its fixed input,
without scanning engineering files or asserting that its context remains current.
Live work retains precedence. If older continuity inputs changed, the overview explains
that opening the result automatically checks its current sources instead of requiring
another investigation first. The result page checks its own basis before a save.
Only a unique newest operation in
an untruncated, readable index can supply the suggested investigation link; a newer
ordinary, failed or unknown operation, an ambiguous time, or an unreadable archive does
not fall back to an older successful report. Once all exact business answers from that
report are saved, it remains historical and no longer takes the primary action.

## Continue a bounded investigation automatically

On a current investigation result, choose **Continue investigating automatically** once
when the report still has follow-up, access or conflict findings and the task is in
`design` mode with an enabled native connection. The system then organizes a literal
file-read plan, reads eligible declared local files and requests analysis of the captured
evidence. It can repeat this cycle without asking you to prepare and send every round.
There is no new dependency, budget or phase form to fill in. Reading the page or saving
business choices does not start a new delegation. During an active delegation, saving
its exact business answers allows the system to check whether the existing work can continue.

This version uses only the `local-file` reader and the existing native session. The
reader executes no shell commands, online searches or platform CLIs. Native planning
and analysis use the host's existing read-only file capabilities, which may use its
shell tool to inspect retained records; they do not grant new tool permissions.
Paths must stay inside the selected declared sources or coordination root, outside
exclusions; directories, symlinks and binary files are rejected. A proposed read needs
an exact current citation as its basis. The system checks the task, source binding,
report and captured evidence again before subsequent steps. It does not replace a
changed basis with a newer report silently.

Each delegation has fixed limits: at most **two investigation cycles**, **four native
turns**, **16 file-read attempts**, **2 MiB of captured source content** and a **15-minute
scheduling window**. Each target is limited to 256 KiB. The two turns in a complete cycle
plan the reads and analyze their evidence; an empty plan or no completed reads can end
earlier. Attempts include blocked or failed reads, so the displayed count is not a
successful-file count. Citation and archive checks have separate bounded read budgets;
2 MiB is not a limit on all filesystem I/O. These limits are shown in folded scope
records rather than presented as user configuration.

In newly started delegations, unanswered business questions block only reads whose plan
declares that dependency. Independent reads continue, and waiting alone consumes no read
attempts. If the first cycle captures independent evidence while dependent reads remain
queued, the system analyzes that evidence and publishes a readable report before waiting
for your answers. The report preserves the original business questions and identifies the
unread branches; capturing a file does not by itself establish a fact. Without a completed
independent capture, it waits without inventing a report or consuming an analysis turn.

The result page and task progress link to the exact business questions in that report.
After you save those answers, the same owner checks the original report, exact task revision,
source files, scope and permissions before continuing. The next plan must retain every
queued branch's read target, question identity and decision dependency; it cannot silently
drop or replace one. Completed reads remain retained, and subsequent native work is prepared
against the new task basis. The old report remains historical, not relabeled current.
The original time, turn and read limits still apply.

New explicit investigation and typed delivery answers retain a continuation intent in the
same Work revision transaction as the answer. Its identity binds the original report or
progress record, decision input, committed revision, exact basis and payload digests. The
server selects the original live owner, authority and native session binding, or records
manual continuation when no eligible owner exists. The investigation rebind or delivery
round record claims that exact committed intent under the workspace lock before further
work can be dispatched. Saving an answer, local claiming and native execution are separate
facts. The investigation result read can inspect the retained intent and claim without
resending anything. An absent or changed proof cannot authorize replay, and a manual
intent cannot be retargeted to a different owner. These are local transaction records,
not a distributed scheduler or an exactly-once provider delivery guarantee.

Saving and continuation have separate outcomes. If answers were saved but continuation
is blocked or unconfirmed, the page keeps the saved answers and asks you to inspect the
retained state rather than enter them again. While the same workbench owner is available,
later reports can display the original answers only when their complete question definitions
and exact provenance match; no new decision
record is created. A mismatch remains unavailable, not an unanswered questionnaire.

The system never supplies a default, selects a business option or saves an answer for you.
Other task or source changes still stop further dispatch. Stopped, expired, unknown or
ownerless delegations do not resume on an answer. Old version-one archives are not upgraded
or restarted. If the current native turn asks
for a permission or another explicit response, use **Handle the current request**.
The coordinator waits for that same turn; other steps remain queued. It never approves
the request or moves to a replacement session to bypass it.

The decision-impact diagnostic checks which retained read-plan steps declared a dependency
on the saved answers. It verifies the original report, delegation, claims and native
operation bindings. These are historical dependency records, not permission to resume or
evidence that other branches remain applicable. Missing or inconsistent archives keep the
diagnostic unavailable even when some branches are readable. The separate answer-continuation
path uses immutable basis and revision checks; the diagnostic itself grants no scheduling
authority. General branch recalculation and cross-process continuation remain unsupported.

The host must report an effective `read-only` policy before a delegated turn is sent.
The workbench does not narrow a broader policy or create a new sandbox; a policy label
alone is not proof of operating-system isolation. Investigation instructions prohibit
project checks, operational commands, source edits, implementation, deployment and acceptance. Reported file changes,
changed task/source evidence or changed effective native permissions prevent further
steps. An existing preview, active operation or busy native lookup is not taken over.
Ordinary session preparation and sends are excluded while the delegation owns the
connection; inspecting work, responding to a request and explicitly interrupting a native
turn remain available through its existing controls.

The page shows a brief state, the current work and the latest retained report. Details
contain limits, counts and original stop reasons. After you explicitly start the delegation,
or open its currently verified business-question entry, the report page can display its
newest report in place without another manual selection. Each switch checks the same
delegation, original report, latest operation and report digest, and current owner. A late
response cannot replace a newer selection. This follows report presentation only; it does
not answer questions, approve requests or start another delegation.

Explicitly opening a historical report keeps that report selected. Automatic following
also pauses while a draft exists, a save is pending, storage or reads cannot be verified,
or the delegation is historical, unknown, stopped, failed or has lost its owner. The current report and
input remain visible. Manual report links still read the selected report and retain each
report's draft; an in-flight save or an unretainable draft prevents that switch. Opening the
latest result can show the same delegation even after all engineering findings become
facts, without starting another one.
When a final report has no subsequent step, its original producing delegation is resolved
from the exact retained request, predecessor analysis claim and complete archive. Opening
or refreshing that report retains the original summary and consumed limits; it does not
reserve a successor, reset a budget or start more work. Merely citing the same previous
report does not make a separately created investigation part of that delegation. If the
candidate ownership records are damaged or inconsistent, the state remains unavailable
instead of offering a fresh start.
Report provenance is separate from reserving a subsequent step. An explicitly requested
new delegation still follows the existing eligibility and exclusive-claim rules; reading
a report does not create that reservation or authorize the new work.
**Stop further investigation** prevents new steps; it does not interrupt an already running native turn.
The 15-minute limit likewise stops subsequent scheduling, not the current native turn.
A `completed` delegation means this bounded investigation ended, not that every question
was resolved or any result was accepted.

The task overview, AI work page and work history share the same server-checked summary of
the whole delegation. During active investigation, they lead to progress or a pending
request without requiring another session selection or instruction. History groups
verified planning and analysis steps under a collapsed detail section instead of showing
their internal instructions as separate work titles. An operation link appears only after
its matching native request has been retained; a claimed or prepared step alone cannot
produce that link.

Before starting, the browser retains the exact request ID and report reference in tab
session storage. If that cannot be retained, starting is disabled. An uncertain start or
stop is recovered by reading that same ID, never by automatically repeating a submission.
A failed state read preserves the previous information as historical and stops polling
until an explicit refresh succeeds. Retained local archives bind the original report,
plan, native preparation and file-read receipts; an uncertain or damaged record cannot
become an automatic replay. A process exit does not transfer the coordinator to a new
process. A reopened workbench can inspect retained records but cannot automatically
resume the former run. Without a local owner, a single intact archive can be shown as
history; multiple archives require an exact selection rather than guessing the latest
delegation. Unknown work stays unknown and is never replayed by viewing or refreshing it.
This is bounded investigation support, not autonomous full-stack
implementation, delivery acceptance or evidence of measured team productivity gains.

## Keep independent work moving

Use **Ask AI to propose a split** in the parallel-work area to carry the existing
requirement, projects and work items into a proposal request. The request is bound to
`purpose: "work-items"` and contract focus; it asks the AI to inspect original sources
and propose consumable outputs and dependencies without changing code or declarations.
This is an instruction to the AI, not a new sandbox or a change to native permissions.
Preparation, session selection and sending remain explicit. CLI users can prepare the
same context with `clinx task handoff TASK --purpose work-items` or use that option with
`task continue`.

After a native turn, return to **Review work-item proposal** on the task. Only the
selected operation's intact, completed final reply can supply its proposal. Other AI
tools can receive the copied request; paste their complete reply back into the same
area. Pasted replies are labeled as an unverified external origin. No static breakdown
is substituted when the AI supplies no usable proposal.

Review the summary, open questions, proposed outputs and added/changed/removed items.
Edit titles, outputs, projects and dependencies directly, then explicitly adopt the
complete list. Existing items omitted by AI are kept in the editable list; removing one
requires an explicit action. Unknown project/scenario IDs, missing prerequisites and dependency cycles
must be corrected before saving. Adoption saves the reviewed work-item declarations and
the original suggestion in the same task revision. It does not start work, mark outputs
available or accept delivery. The task explicitly references its adoption record; an
archive left before a contract replacement is not guessed to be the current adoption.

The adopted suggestion remains available after closing the tab or restarting the local
workbench, including pasted text, the original items, reviewed edits, source identity and
questions raised at the time. These questions are historical context, not a statement
that they remain unresolved or have been solved. Continue through the ordinary AI work
page: the current task and its explicitly referenced adoption context travel together.
Long context is bounded, with an exact record locator retained. Missing or changed
archives remain visible gaps; another record is never substituted. Native source checks
establish local consistency, not authorship attestation against a workspace writer.

Drafts and uncertain submissions remain in this browser tab's session storage. After an
uncertain save, check the current declarations and their exact adoption record before
taking another action; matching work-item text alone does not confirm the archive. No write is
automatically replayed. If current declarations differ, you can explicitly end recovery
while retaining your edits and the original submission, then recheck before another save.
A changed requirement, referenced file or declared source input
keeps the proposal readable but prevents adoption against the old basis. The final save
rechecks that basis under the task writer lock before staging a revision; this does not
atomically lock external source editors. This version does not automatically merge an
old proposal with a revised task: retain the edits and request a current proposal. Native
reply archives are bounded; incomplete, truncated or ambiguous proposals are not guessed.

A requirement can optionally declare work items. The homepage keeps their outputs,
projects and dependencies together; existing tasks need no migration or mandatory split.
Use **Add work item** to record a small, meaningful deliverable, select its projects
and choose any prerequisites by title. The editor previews the change before saving.
A definition revision changes the task agreement. New progress notes bind the shared
task requirements, the item's declaration, its project inputs and dependency handoffs.
Adding, editing, removing or reordering independent work items does not invalidate those
notes solely because the work-item list changed. Older notes retain their original full
task binding and can require an explicit review; their records are never migrated or
rewritten automatically. Progress notes are separate append-only records.

Shared requirements, task reference files, configuration, the item's own inputs and
dependency changes still require review. Source changes are evaluated at the declared
project-input scope, not by inferred file or interface impact. The list explains what
changed; each row shows one primary action, with other actions under **More actions**.
AI previews, engineering checks and scenario reviews retain their complete task binding.
A current progress note therefore does not make a previously prepared action or test
result current: prepare again after a task revision before sending or executing.

Dependency readiness means that the declared inputs can be read and every prerequisite
has an explicit, current local handoff statement. It is not environment readiness,
verified implementation, business acceptance or release approval. A blocked service item
does not change an independent item's progress. Downstream implementation waits for its
declared dependencies; investigation and contract preparation can still inspect the
blockers. A project or dependency change can require another review without deleting the
old notes or inferring that a native operation stopped.

Record progress only when there is something useful for the next person: current work,
a concrete blocker, or an explicit statement that the output can be used downstream.
The actor and responsibility labels are self-entered local metadata. A handoff statement
does not inspect an artifact automatically and is separate from scenario review and
machine checks. An unavailable or damaged latest history never falls back to an older
positive statement. Concurrent edits retain the draft; an uncertain progress save retains
its exact identifier and is recovered by reading that submission before any explicit retry.
Definition saves use the existing task revision protocol: inspect the current definition
after an uncertain response instead of treating a repeated save as idempotent.

Preparing AI work preserves `{id, declarationDigest}` from the work item through the
continuation, original operation and linked results. The selected project must belong to
the item. Historical operations without this association remain task-level records;
matching a project or timestamp does not establish a work-item link. CLI callers can pass
`--work-item JSON` to `task handoff` and `task continue`; browser users choose the titled
item directly. Ordinary tasks retain their existing behavior.

This version narrows the AI continuation's dynamic source context, not the verification
claim. A linked check still evaluates the complete selected claim; a missing unrelated
source can therefore still prevent that check. Shared task reference files remain a
conservative prerequisite. One operation owner, shared by its HTTP interfaces, owns at most one live native turn:
the list exposes independent preparation and recorded progress, not a parallel agent
scheduler, authenticated assignment or team notifications. Each item retains at most
128 progress records and 4 MiB; a graph inspection reads at most 1,024 records and 16 MiB.
Incomplete history is reported as unknown. Direct dependency text in a continuation has
a shared 64 KiB budget; omitted text retains its exact record locator for inspection.

## Use the installed Codex CLI

```sh
clinx workbench --with-codex --locale en
```

On macOS/Linux, when an installed Codex is available, the current **AI work** preparation
view offers **Connect Codex and continue**. This explicit action starts the installed `codex`
executable from absolute PATH entries and prepares a private Unix connection in the current
workbench. A successful connection rereads the same request and preparation selection.
The original task and complete work selection, including delivery, inquiry, repair and
continuation bindings, remain attached to the return path. No terminal command, new
workbench address or socket entry is needed. The connection action itself creates no
session and sends no work. For continuous delivery, review the preparation and choose
**Start delivery**; that explicit action creates the dedicated thread and goal. Connection
settings retain the existing session tools for workflows that need them.

The `--with-codex` option performs the same startup when launching the workbench. Merely
opening the default workbench or connection page launches nothing. The read-only `review`
entry does not enable in-place startup; `review --allow-host-setup` still only permits
connecting an existing endpoint. Where in-place startup is unavailable, the page retains
a copyable startup command. Copied context remains available for other AI tools.

Before starting, the tab retains a request ID. A missing response keeps that ID and uses
read-only status recovery; it never automatically sends another start request. The operation owner
retains up to 32 startup attempts for its lifetime and never reuses an attempt to restart
a process. Reopening only the HTTP interface does not reset this limit. A confirmed failed attempt permits an explicit new attempt. A bound endpoint,
a pending startup or an unconfirmed cleanup prevents a replacement connection.

The adapter starts `codex app-server --listen unix://PATH` in an owned temporary directory,
without a shell, native configuration overrides, session creation or a work turn. Startup can
update native logs/cache. Authentication, model access, hooks, tools and permissions remain
Codex-owned. For continuous delivery, explicitly choosing **Start delivery** creates the
dedicated thread. Optional session tools still require selecting or creating a session and
reviewing its prepared request before sending. A running connection process does not
establish account access or delivery quality.
The [official App Server documentation](https://learn.chatgpt.com/docs/app-server#protocol)
still describes experimental protocol/transport support. This is not a production-readiness claim.

Keep the startup terminal running during work. Normal workbench shutdown stops its owned
Codex process group and removes its temporary connection directory, which can interrupt native
work. Existing session records remain in Codex. Unexpected native exit is shown in connection
status; the process and work are never restarted or replayed automatically. Restart explicitly,
inspect native history and effects, then prepare further work. Forced termination of the
workbench can leave its child process/temporary directory for local inspection. Missing CLI,
unsupported transport, invalid socket permissions, startup timeout or occupied workbench port
fails startup and cleans up the owned process. No software is installed and no other host is stopped.

`--with-codex` is available only on `workbench` and cannot be combined with `--codex-socket`.
It enables the existing native session and reviewed-turn route; it does not enable project
check execution or the independent metadata-reader capability. Default startup and static
project discovery do not launch Codex. To reuse a team-managed endpoint, use the option below.

## Connect an existing AI host visually

```sh
clinx workbench --allow-host-setup --locale en
```

Open **AI connection settings** from the task's AI work page. Enter the private local Unix
socket path supplied by your existing Codex host; select whether dedicated session creation
is allowed, then choose **Connect and check**. The server validates the socket's canonical
path, owner and private permissions, completes the protocol handshake, then calls `account/read`
once with `refreshToken: false`. **Connect Codex and continue** performs the same check after starting
its owned host. Reading connection status (`GET`) returns the retained observation without
querying the native host. The flag skips a requested proactive token refresh; the host may still
query its routing or recover authentication itself. The check does not start login, read sessions,
attach a thread or start a turn; checking an existing endpoint does not discover or launch a host.

Authentication is shown separately from the connection:

- `configured`: the host reports configured authentication.
- `not-required`: this provider does not require OpenAI sign-in.
- `required`: the host reports no usable account; check authentication settings in the host.
  Providers using Headers authentication may not report an account, so this is not proof that
  you are signed out.
- `unknown`: authentication has not been confirmed. Unsupported or malformed responses,
  read failures and the 15-second account-response deadline remain unknown, without an automatic retry.

An unknown account observation preserves an otherwise valid connection binding. No account
details are displayed, and neither authentication nor a successful handshake proves model access,
runtime readiness or delivery acceptance. The configured endpoint is not continuously monitored.
A failed socket or protocol check hides **Continue** until another successful check; **Back**
keeps the original task reachable without resending work. When the host reports no usable account,
the return action is labelled **Return to current requirement** rather than suggesting work is ready.

Connection navigation and reloads preserve every work selector except the access token, including
delivery, inquiry, repair and original-work bindings. Empty, repeated or invalid selectors remain
available for the destination's validation; they are not silently discarded to create ordinary work.
After connecting, continue with the same requirement and retained work selection. For continuous
delivery, review the preparation and explicitly choose **Start delivery**. Other session tools
retain their explicit session selection and request review before sending.

Setup is independently opt-in: `review [ID] --allow-host-setup` also supports it. Default
`workbench` and `review` cannot accept a user-supplied endpoint from the browser without
this option. The workbench's **Connect Codex and continue** action starts its owned connection. The configured binding
and its session-creation permission last for this operation owner's process; neither is written to the
project. Changing a configured endpoint or its permissions requires restarting the owner process;
reopening only the HTTP interface preserves both. An existing
startup-configured endpoint can be explicitly checked without enabling visual setup; failed
diagnostics preserve its binding and do not interrupt native work. Socket identity is rechecked
before use; replacing the socket never silently adopts the replacement.

A connection request retains its ID in this tab before sending. Failed or missing responses
keep that ID for a read-only status check rather than automatically reconnecting. The owner
retains up to eight attempts in memory and returns the same known attempt for an identical ID;
different input under that ID is rejected. Concurrent checks are rejected while the original
check remains readable. Reopening only the HTTP interface preserves these attempts.
Restarting the owner process creates a new connection manager; this is not cross-device
recovery or shared team configuration. No host password or API key is accepted by this page.
The [official protocol](https://learn.chatgpt.com/docs/app-server#protocol) describes this
adapter's Unix socket transport; the upstream protocol/transport remains experimental.

## Open another interface while keeping current work

In **AI connection settings**, expand the advanced **Workbench interface** section.
Choose **Prepare a new workbench entry**, then explicitly select **Open workbench** to
open the prepared address in a new tab. Preparation does not navigate, close the old
interface or send AI work. The original page and its unsaved drafts remain where they
are; drafts are not transferred to the new address.

The interfaces share the same operation owner in the running CLI process. It retains
the native connection, pending approvals/questions and running project checks. Closing
or replacing only an HTTP interface does not stop that work. Closing a browser tab
already leaves its HTTP service running. The new interface can inspect the same operation
and submit an explicit answer to its still-pending request; opening it does not approve,
resume or replay work. The owner keeps its original workspace root, task scope, selected
receipt/claim, capabilities and native configuration. A new address does not expand them.
Each interface has its own access token and same-origin checks. The new task entry carries the
full work selection, including empty or repeated selectors for destination validation, and uses
its own token rather than forwarding the old one. Opening it does not convert delivery, inquiry,
repair or continuation bindings into a new ordinary request.

The page saves a request ID before preparing the entry. If the response is unconfirmed,
**Retry this workbench entry** explicitly retrieves the same retained outcome or address;
it does not create another interface for that ID. Invalid or unavailable recovery storage
blocks new requests. An owner retains at most eight new-entry attempts, including failed
attempts; closing an interface does not reset this limit. These records live in process
memory. This limit is separate from host-connection or native-start attempt limits.

Keep the startup terminal running while you need its local owner. Ctrl+C, SIGTERM or
normal CLI shutdown closes its interfaces, cancels owned checks and stops only its own
temporary Codex process. Externally managed native goals keep their host-owned lifecycle;
detaching this observer does not pause them. A separate CLI process does not recover the
old owner's pending requests or hot-reload its code. Reopening reads retained operations.
If the original host and socket survive, explicitly observe a goal or use **Check native
result** for an acknowledged ordinary turn. Neither read resumes an unloaded thread,
recreates approvals or replays unresolved work.

## Update progress without leaving the task

Use **Update progress** on the task overview to record what is done, the next step and
any blockers or decisions needed. Choose In progress, Blocked or Ready to hand off;
Blocked requires a concrete blocker. Handoff focus is optional to adjust under details.
**Save progress** appends a checkpoint used by the task list and the next prepared AI
context. It does not change verification results, assign an identity or notify anyone.
The entry uses task-write permission: enabled by `workbench`, or explicitly through
`review --allow-task-writes`.

Expand **Responsibility and handoff (optional)** to record the agreed task owner, result
reviewer and intended recipient. Each entry is a person or team label, up to 160 characters.
Saved labels appear on the task overview, requirement cards and prepared AI context, and are
searchable across the workspace. Empty roles stay out of the overview. These are declared
coordination records: they do not identify signed-in users, grant access, record a recipient's
acceptance or send notifications. Updating progress preserves current labels in the editor;
clearing them explicitly removes them from the next saved note. Older tab drafts remain readable,
and a pending save from an older editor is checked using its original request.

Unfinished text is retained in this tab and server session, including when the editor is
closed. It is not shared or a backup. A changed progress record or task/source binding
stops a stale save and keeps the draft. **Read latest progress** shows the latest note
without replacing your words; compare it before saving. When a save response is lost,
**Check last save** reuses the original content and basis. An identical immediately
preceding save is acknowledged without appending another checkpoint. If newer progress
exists, review it before deciding what to save. An unreadable latest record is never
silently replaced with an older note. Storage failures are shown; keep the page open
until the text is saved or copied elsewhere.

Reading progress displays **Reading…**; only submitting displays **Saving…**. Until the first successful read, fields stay disabled and no current status is assumed. A failed first read can be retried; a successful retry loads the actual saved note. If a draft already exists, the latest saved status is shown separately and does not overwrite that draft.

## Continue from a failed result

When the selected verification scope has a current failure, **Prepare AI repair** carries that exact run into the same task. The next page shows the selected scope and a return link to the original result. Its receipt identity, failure reasons and original log references are included in prepared context; no work is sent by navigation. This uses the existing reviewed sending flow. If AI is not connected, the work page offers connection for the same task; portable context copying remains a separate explicit choice.

The selection survives page reload without retaining the access token in the URL. Receipt replacement or a different task agreement is rejected; return to results and review again. Source changes make old findings historical and invalidate an already prepared context. After a scoped repair, run the relevant maintained checks and compare the new result with the retained original. Preparing repair is not a repair outcome.

## Start with the task overview

For the short start-to-review path, read the [everyday work guide](daily-work.md).

The task has three primary destinations: **Overview**, **AI work** and **Results**.
**Details and tools** opens its brief and materials, team collaboration, scenarios, acceptance
and evidence; the menu stays closed until requested, with its current tool named in the
summary. **Run project checks** remains available separately when enabled. **Settings** in
the sidebar contains workspace setup, AI connection and shared checks.

The breadcrumb retains the current task; its name returns to **Overview**. The overview
shows the goal, one current action, available results and recent progress. Requirement
resources, recorded-item counts, declared surfaces and technical records remain in supporting
details. On smaller screens, navigation adapts while the task context stays visible.
Read-only pages remain available when writes are disabled. Browsing never starts checks or agents.

The workspace homepage reads configuration and declared directory locations separately from the
requirement list. Its primary action leads to initial setup, configuration repair, directory review,
or a new requirement according to that read and the current session permissions. A browsing
session points to existing requirements instead. Loading, failed and superseded reads do not
leave an old action presented as current; a setup-read failure does not hide requirement records.
Recorded setup uses a compact strip so requirements stay in view; missing or damaged setup
keeps its explanation and recovery action prominent.
This summary runs no commands, discovers no host, and reads no source-file contents. Finding
directories is not verification of input scope, AI connectivity, checks or deployment readiness.
Search and pagination appear when there are records or additional pages to navigate.

Work cards show the title, responsibility labels and a main action. A bounded set of displayed
cards reads the same current task facts used by the overview to show progress, questions,
results or feedback. A failed or unavailable summary keeps an **Open work** fallback rather
than presenting an earlier status as current. The task title also opens its overview.
**Recorded context** contains the saved next step, blockers and handoff time. These saved
notes remain distinct from current work summaries and business acceptance. Navigation never
starts execution.
**In progress**, **Blocked**, **Needs handoff**, **No progress yet** and **Read issues** filter the
workspace across pages, not just the currently displayed cards. A damaged latest handoff is a read
issue; it does not become “no progress yet” or fall back silently to an older note.

**Search workspace requirements** searches recorded names, identifiers, modes and the latest
handoff's focus, state, responsibility labels, full summary, next step and all blockers across pages, including text
omitted from card excerpts. Submit the field or press Enter. **Clear** removes search words
while retaining the selected state; **All** removes the state filter while retaining the words.
The query and state remain in the local URL for reloads and browser back navigation. Matching
uses literal words, case/width normalization and requires every word; Chinese mode/state labels
are also recognized. It does not search source code, referenced documents or live AI state.
No project commands run.

The task overview puts the current action first and shows a result section only when a result
can be located. Available results precede recent progress; empty result and feedback panels do
not occupy the main view. Incomplete feedback reads remain visible. Requirement resources and
technical records sit in the supporting context area. First-use guidance stays brief and is
hidden when recorded work exists or the activity read is incomplete.

Once its records have been fully read, an unused implementation task or a newly entered design-mode
requirement awaiting review can offer **Prepare delivery**. This opens the existing delivery preview;
starting still requires reviewing the scope and permissions and explicitly choosing **Start delivery**.
Prior work, saved progress, evidence, feedback or incomplete reads retain the established navigation.
Ordinary design, diagnosis and review tasks keep their own continuation paths.

When the current delivery awaits review and its completed native goal or operation is confirmed,
the main action appears with its result and opens that exact output. The **Results** navigation
keeps the same result identity. An explicitly selected receipt and claim remain selected. If the
current delivery cannot be confirmed, the main action returns to its original record for inspection;
it does not substitute an older result. A completed AI operation remains separate from business acceptance.

The task's **Back to requirement list** breadcrumb restores the last valid filter in this
browser tab. **All requirements** and the brand still open the unfiltered list. This optional
tab-local memory stores only search words and state, never an access token or an arbitrary
destination; unavailable storage leaves the ordinary workspace link in place.

Each response inspects at most 200 summaries. The browser continues across batches until it
has 50 matches, reaches the end, or consumes ten batches; **Continue searching** resumes the
unsearched range. **Stop search** aborts the browser read and retains completed batches; an
already-started bounded server read may still finish. Failures keep partial results and the
last consumed cursor. New searches discard previous results and ignore late responses.
Read failures are counted even when the record does not match; up to ten issue details from
the current segment are shown, with potential missing matches labelled. Progress counts cover
the current segment, not the entire workspace. Lexical cursors are not a snapshot: concurrent
changes before the cursor require a fresh search. Search accepts at most 200 characters and
rejects control characters. Large indexes still require directory enumeration to select each
bounded batch; this is not a persistent full-text index.

The next action first considers AI work held by this operation owner: pending input, then
active work. It next considers changed context and active feedback, followed by the selected
result when applicable to the current task. It then considers saved blockers before suggesting
continuation according to the task's mode. An operation saved by another instance is not assumed to be live. These are
navigation suggestions, not an agent plan or permission grant. Only the selected scope is
assessed; its result does not establish completion of the whole requirement.

Detected task-input changes are visible on the overview itself, under **Changed task inputs**.
Known categories use plain labels for project/check setup, requirements/design references
and project files. When changes are the next concern, the panel opens in place; its list
does not assert business impact. Continuing the investigation remains a separate action.

Missing scenario targets remain visible but do not block requirement analysis, implementation
or running already-configured checks. The task's mode, execution permissions and each check's
existing prerequisites still apply. A complete target declaration establishes neither execution
nor readiness. Scenario rows show affected surfaces and target-field gaps; target fields appear
before the longer step descriptions when expanded. Preview and reviewed save are still required.
Historical failure assertions require review of their current impact. Dismissed/resolved feedback
remains in its index but does not alone force navigation back to feedback. Counts cover only
indexed records; truncation/issues stay visible. Scenario declarations and recorded-item counts
are never completed coverage or delivery progress.

The overview has no second set of task tabs. It shows requirement, AI-work and review facts,
a suggested next action, active problems and an activity list. Activity joins the bounded AI,
observation and feedback indexes, prioritizes live requests, and links directly to each original
record. Recorded AI completion and observation outcomes remain separate from delivery acceptance.
Incomplete indexes are labelled; unchanged polling keeps activity links in place.

Open **Report a problem** or **View all feedback** from the overview. Each subview has **Back to
overview**. Explicit `#view=report` and `#view=feedback` links also work in another tab; an ordinary
visit starts at the overview rather than restoring a hidden subview. Original receipt files retain
their detailed evidence view. Draft retention for these overview editors remains opt-in.

Refreshing hides old overview facts until the newest read succeeds. If that read fails,
the overview remains unavailable instead of presenting its old result as current. Older
responses cannot replace a newer selection. This local overview is not a completion score,
remote monitor or verified team identity.

A failed overview read does not prevent reading an existing feedback deep link. The page
uses the task route or authenticated task metadata to match the report to this task. This
requires no new user input and does not expose task identity in the unauthenticated HTML
shell. Missing or conflicting identity leaves continuation unavailable until it can be checked.

A blocked saved handoff, or one with recorded blockers, suggests **Review and update progress**
when task editing is enabled. This opens the existing progress editor with its current record;
nothing is saved or sent to AI until the user acts. Read-only sessions instead open **View full
handoff**. Recorded blockers are not assumed to remain current and do not disable AI preparation
or other unaffected work. Live AI requests, changed inputs, active feedback and an applicable
selected result retain their priority; the handoff remains a follow-up suggestion.

Long next-step and blocker text is excerpted to 120 Unicode characters plus an ellipsis in the
primary action. **View full handoff** exposes the complete summary, next step, every blocker and
saved time on the same page. Saving an updated note with no blockers restores the ordinary
continuation suggestion when no higher-priority action applies. First-use guidance stays hidden
when saved work exists or activity reads are incomplete or unavailable. Compact navigation and
spacing on narrow panels preserve the same links and controls.

## Review the selected work and actual behavior

**Results and verification materials** shows recorded observations before run selection.
An observation producer can include optional `experience: { title, url }` metadata through the
existing evidence CLI or attachment API. The result card then offers **Open preview** and, when
feedback is enabled, **Give feedback on this result**. The title, link and recorded target are
bound to the same archived record; feedback rechecks that exact record digest before importing
its context into the existing draft. No new manual fields are required in the attachment editor.
The link must be plain HTTP(S), without credentials, whitespace or backslashes. It opens only
when clicked, in a separate tab without opener or referrer access. Rendering and inspecting the
record do not fetch the link, start a service or check its availability or deployed version.
Unassigned and historical observations retain their own entries; neither the entry nor a newer
observation supplies a missing scenario target or establishes acceptance. Old records remain
unchanged and acquire no inferred entry. Source applicability and archive integrity are still
available through the existing inspection action.

The first panel keeps the intended outcome, current engineering assessment, condition coverage
and recorded active feedback together. It offers one next action from the same snapshot: inspect
connected or unknown AI work, reconcile an unavailable or stale result, follow up feedback, choose
a run, or inspect the remaining conditions and actual behavior. These actions navigate or reread;
they do not execute checks, submit AI work or make an acceptance decision.

Condition support is counted only when the selected receipt has a current local assessment.
Stale and unknown applicability do not reuse historical support. All declared conditions remain
available even without business scenarios, with outside-scope conditions explicitly unassessed.
Conditions still needing review appear before supported conditions.
Original assessment reasons expand on demand. Active feedback without a scenario is also visible
in this panel; incomplete or unreadable indexes never imply that no other issues remain.

Click **Open this feedback**, a feedback title, or **View feedback details** to inspect the issue
beside its result. The panel first shows actual and expected behavior, latest progress and the
recorded next step. Reproduction, targets, latest-event reference checks and history expand on
demand. Opening it fetches the complete feedback history; the summary index alone is not an
inspection. Modifier-clicks retain the original standalone feedback link. **Close details** or
Escape returns focus to the entry. Selecting or redrawing another result or scenario closes the
panel and invalidates pending reads; late responses cannot restore it.

Feedback follow-up from a scenario or code review also reads the exact report before
navigating. The sequence and original latest-event digest travel with the selection;
an unreadable or changed report stays beside the result for inspection.

**Retry reading this feedback** retries only that read. If the inspected report or latest event
differs from the result snapshot, follow-up is withheld until **Refresh results and this feedback**
rereads the summary and the same feedback. Neither action replays a check or writes feedback.
The continuation preserves selected work and receipt proof; a scenario is supplied only when it
belongs to this feedback and remains declared. Unassigned or former-scenario feedback is not
assigned to the currently viewed scenario. Follow-up retains the inspected sequence and raw
latest-event digest. Preparation rereads the feedback and rejects a changed selection instead
of silently adopting unseen updates. A missing or malformed identity requires inspection again;
no user-entered version field is added. Recorded resolution, consistent history and local
reference support remain separate from actual acceptance.

With feedback writes enabled, choose **Record handling progress** beside the inspected issue.
Select its state, enter your name and handling summary, and provide a next step while the issue
is open, investigating or awaiting verification. Expand **Supporting evidence** to select
references explicitly, then **Save update**. This appends to the original feedback history using
its inspected sequence; the full feedback editor remains available.

Evidence choices show the selected engineering check and prioritize observations from the
feedback's original scenario. Read and inspect an observation before checking its box; compare
its outcome, archive integrity, local binding and target with the original report. At most eight
records can be selected. Refreshing never replaces their pinned byte identities. References are
optional for progress updates; **Record as resolved** requires at least one reference, with every
selected reference supporting current local resolution conditions. Unknown applicability is labelled, and saving rechecks all
references. Recording resolution does not establish requirement acceptance or release approval.

One update draft per task is retained in this tab and local review session. **Hide and keep draft**,
reading another issue and refreshing results preserve it. Replacing unsaved work with another
issue's editor requires confirmation. **Continue editing** restores the draft and reads its original
history before submission. This is tab recovery, not shared team storage; if storage fails, keep
the page open and restore storage before submitting.

If a save response is lost or cannot confirm the update, its exact submission stays retained while
other results remain readable. **Inspect previous submission** only reads history. If no matching
update is observed, you can inspect again or explicitly **Retry unchanged submission**; the earlier
request may still be in flight. If another update occupies the sequence, review that progress and
explicitly **Keep draft and use reviewed record** before saving again. Reloading never resubmits.
A server error also keeps the original submission until history is inspected; it is not proof that nothing was written. If an error response has arrived and the inspected history contains no matching update, **Adjust draft after inspection** permits editing with the same original sequence.
A confirmed save and a failed summary refresh remain separate: refresh the summary without saving
again. None of these reads, updates or recovery actions starts checks or AI work.

Open **Review results** to read a selected AI operation, engineering result and the current
business scenarios in one place. A link from an operation keeps that operation selected.
Otherwise, the unselected view expands up to five recorded-run cards; click **Review this run** on
the intended card. All indexed runs remain available in the expanded selector. When a selected AI
work record has explicitly linked checks, the page can select its latest recorded attempt as described
below. It never infers linkage from nearby timestamps or AI prose, or selects an unrelated newest run. Refreshing and changing scenarios
keep your explicit selection. A check operation fixes its original receipt and claim; selecting
another receipt replaces that operation selection. The selected scope remains visible, and
design tasks are labelled as design review rather than implementation acceptance.

Choose a scenario to see its expected behavior, related selected checks, explicitly linked
observations and feedback. Changed or removed historical scenarios remain distinct from current
declarations; records without a current scenario stay in the supporting history. Missing target
details do not prevent reading engineering results. Only a plain HTTP(S) entry without embedded
credentials becomes an external link; opening it does not establish target readiness.

Use **Inspect saved observation** before preparing feedback from an observation. The read shows
archive integrity and local binding, then offers a feedback draft pinned to the returned record
digest when feedback is enabled. It neither saves feedback nor promotes a recorded pass to
acceptance. Without direct AI-turn capability, the scenario action is labelled **Prepare AI context**.
Scenario and feedback continuation links enter the same AI work page, preserving the selected
scenario and feedback without attaching or sending. If AI is not connected, the page offers connection for that requirement. Scenario review keeps the verification focus; following an active problem prepares the implementation focus with that explicit feedback.
Scenario actions lead to the existing check, observation and AI-work flows; execution
and writes retain their own explicit steps and permissions. Failed reads clear the affected view,
and late responses cannot replace a newer selection. If a link or saved selection is unusable,
**Clear unavailable selection** remains reachable from the error view and returns to an
unselected review without editing the URL.

Scenario feedback starts with the current scenario and declared expectations; actual behavior,
target and reproduction steps remain for the observer to supply. Existing drafts and uncertain
submissions are preserved. Saving a report offers a return to the same scenario and a continuation
with that report. Rechecking a scenario prepares a fresh plan instead of restoring another
scenario's saved operation. In read-only sessions, **View check plan** preserves that scenario
without enabling execution. External evidence requirements and assessment reasons remain visible.
Observation cards expand to show the actually recorded target, version, environment and data identity.
If an inspected observation's raw metadata SHA differs from the index, its old card is withdrawn and a
refresh is required before drafting from it. Result aggregation also rejects changes detected by
rereading the bounded observation and feedback indexes; this is not a filesystem transaction. Opening a receipt's files keeps the explicitly linked
receipt and claim; it does not reuse another remembered selection.

When a task has no verification scope, or the selected scenario has no mapped scope, the checks
page shows **Prepare verification plan** instead of empty run controls. The link opens AI context
preparation at the verification focus and keeps a valid selected scenario. It does not dispatch AI.
Switching to a mapped scope restores plan review; saved and unknown operations remain readable.

Scenario labels distinguish recorded failures, different target values, incomplete metadata and inconclusive observations. They are review priorities, not a fresh verdict about the running application. A later pass or resolved feedback does not erase a historical failure. **Observation recorded** remains neutral and does not establish applicability or acceptance. Index issues and truncation remain visible even alongside a known failure. The primary action opens the relevant observation inspection only when clicked; displaying the list never inspects artifacts or starts work.

From a selected scenario, preparing checks carries the verified work identity and the selected receipt proof when available. Preparing AI context carries that same reviewed proof; an active problem carries its explicit feedback ID. Returning to an original recheck result preserves work and scenario navigation, selects the original receipt and claim, and removes the conflicting current execution selection. Keeping navigation context does not establish that separately selected records are related.

When results explicitly select a readable terminal AI work record, its repair link carries that record's continuation basis plus the new scenario, feedback and receipt proof. The continuation basis binds the original request and result; it is distinct from the request digest used to associate checks. The work page rereads the original record and retains its session and project. The continuation form appears before the original work record; switching to a different work record restores its ordinary placement. Return links retain work, scenario and receipt selection even while initial reads are pending. Opening the link does not connect, resume or send. **Prepare in the original session** checks current inputs and native settings; you review and send separately. New-context follow-ups do not inherit omitted old scenario, feedback or verification selectors, and need no extra instruction when a scenario, feedback or check is already selected.

If selected work is live, unknown, unreadable or incomplete, the result link opens its original record for inspection instead of creating independent work. A changed continuation basis requires selecting the current record again. Preparation uses current inputs, not a restoration of the original source version. Without direct AI execution the original browser work remains readable and keeps its connection entry. Opening the portable copy page with a native predecessor preserves that binding and directs you back to the original work; it does not prepare an independent replacement request. Supplemental drafts are isolated by predecessor and new context. An unconfirmed child submission remains a recovery guard for that parent across context switches; reloading never retries it.

If preparation finds the original session unloaded, an explicit **Connect the original session and prepare** action is offered for that same session and predecessor. It rechecks the record and current context, then prepares without sending. Attachment consent is neither inherited from the original request nor restored on reload.

A selected check still starting, running, finishing or cancelling directs the reviewer to that existing operation. An unknown operation directs them to inspect its retained records and possible effects. Neither state suggests replaying the command or falling back to an earlier pass. Exact work linkage requires both the work ID and request digest; separately selected work and checks stay distinct.

## Keep editing and finding results manageable

Existing acceptance conditions start collapsed. Search their description, ID or group, or
filter by check/external evidence. Filters only change visibility: preview and save retain
every condition. New conditions open for editing with a generated stable ID. Empty plans
start with a `delivery` group suggestion; review it before saving. A confirmed save offers
links to run checks or return to the overview. It does not run anything automatically.

Requirement, scenario, plan, attachment, check-definition, workspace-setup, feedback-update and new-feedback
forms show an unsaved-change indicator. Reload/replace controls on these forms ask whether
to keep editing or discard those changes. Ordinary navigation uses the browser's leave-page
warning where supported. Confirmed saves clear the indicator; an uncertain request does not.
The leave-page guard itself is in memory, not draft storage or crash recovery. Source-location forms do not yet have this guard. Switching or reloading a report checks unsaved feedback updates, including selected evidence, before replacing them. The inline results update editor uses tab recovery as described above; other editors offer optional retention separately.
Actionable save/error messages remain visible while scrolling.

The evidence center searches loaded observation metadata by summary, ID, scenario or target,
and filters recorded outcomes. Selecting a card opens its inspected details. Index labels
remain observer assertions until the existing integrity and applicability checks are read;
filtering is bounded to the loaded index and does not search remote systems. Tabs connect
observations, run results and scenario associations.

**AI work** in navigation, the task overview, feedback, scenarios and result follow-up uses
one stable `/work` entry, which always shows the native work page. If AI is not connected, it
offers connection for the same requirement and retains the selected work. The page shell does
not contact the native host. Reading enabled session metadata does not attach, create or send
a turn. Existing `/agent` operation recovery remains available; `/continuation` is the explicit
alternative for copying context or preparing a terminal command.

Both AI entry modes show saved work for this requirement, independently of tab memory or
whether new browser turns are enabled. Work titles use the recorded purpose, such as
**Understand the requirement** or **Investigate requirement questions**, with a feedback
or general continuation label where applicable. Internal instructions are not used as
titles. A bounded request excerpt (160 Unicode code points) remains under the collapsed
**Original request excerpt** detail; the full original remains in its operation. Open the original
work to inspect or continue it, or open results for a recorded completed, failed or interrupted
browser turn. Unknown work offers inspection, never automatic replay. Opening a selected
operation collapses the history so its progress stays in focus. Explicit new context also
starts with history collapsed. An empty readable index adds
no panel. Five entries appear initially; “Show more work” reveals additional entries already
read, and incomplete indexes remain labeled. This is navigation metadata, not an archive
integrity check or a complete search of native history. Current linked context is preserved;
choosing earlier work is explicit. History failures have their own retry and do not disable
preparing otherwise readable context. The copy entry reads history after primary context and
capability loading, within the local server's two-request concurrency limit.

An explicit stage, scenario, feedback or verification selection takes precedence over the
remembered earlier operation. That earlier work remains an inspectable link. Initial request
text is retained separately for each linked context in this tab and review session. The request preview shows the selected feedback and scenario titles from the same prepared
context snapshot when available, rather than requiring the user to compare identifiers.
Reload
preserves the selected link context while removing the access token from the URL. This does
not persist manual edits to advanced context fields. A pending submission keeps its identity
and must be inspected before preparing again; reload never resends it. Mixed operation/new
context and invalid or repeated feedback/scenario selectors stop the entry instead of silently
choosing one. With no explicit context, remembered-work recovery remains available.

Loading, disabled and failed reads remain distinct compact notices. Prepared
context can still be copied when direct continuation is unavailable; terminal preparation also
remains available. Copy appears before focus and linked-context settings. Full context,
verification rules and original errors expand on demand. Copying rechecks
the context and rejects changed inputs. An enabled capability is not a connection, a prepared
continuation is not an executed turn, and a finished turn is not delivery acceptance.

The overview keeps one named next action and puts full workflow tools behind a disclosure.
Continuation selectors and operation identifiers are advanced controls. Opening checks for
a fresh task selection automatically reads its plan; changing scope or preparing another
check also reads the new plan. These are read-only requests. Running still requires the
visible command review, explicit confirmation and the opt-in server capability; existing
or uncertain operations are inspected instead of automatically replayed.

## Start from workspace tasks

From a task's acceptance plan, **Workspace check definitions** keeps the task ID and the
inspected agreement digest in the navigation fragment. The shared check page reads that
task again and offers a return link, noting changed or unreadable agreements. Invalid or
duplicate selectors do not become return URLs. The link is a navigation hint, not proof of
origin or authority: the visible task identity must still be reviewed. Returning after a
confirmed save highlights the current check definition; it never selects it in a condition,
writes the task, expands source scope, runs a check or automatically restores edits. Save or enable plan draft retention before
leaving; retained edits are restored explicitly after comparison. Missing checks and checks outside the task's
source scope are called out instead of being added automatically.

After loading an existing shared check, **Inspect tasks declaring the selected check**
reads explicit condition references in pages of at most 50 task records. It shows unreadable
agreements and a next-page control. Contract reads are limited to 256 KiB per task; long
titles and errors are shortened. These are independent reads, not an atomic dependency graph,
save-time lock, or a guarantee that every affected task was found. Configuration changes can
also affect tasks without an explicit reference. An empty page, listing end, or missing
reference is not proof of no impact. The read is authenticated and available only in workspace
review mode; it does not execute commands or modify tasks.

The overview's **Conditions, scenarios and verification** view lists all declared conditions,
including those outside the selected claim. Expand it to search by condition, scenario or
check, or filter to the selected claim, other claims, or conditions with no linked scenario.
Each row retains its required checks or external evidence and declared scenario links.
Only selected-claim rows display the existing assessment; shared check IDs and observer
assertions do not promote other rows. A scenario link opens check inspection without executing
anything. Refreshing clears this view until the newest read succeeds. The offline delivery
snapshot includes the same relationships with text search. These mappings do not establish
assertion-level coverage, real environment execution, or a completion rate.

```sh
clinx review --locale en
clinx review --allow-feedback --locale en
```

Open the full URL printed by the command. The first command is read-only; the second
also enables report creation and feedback updates on task pages throughout this
workspace. The token grants that configured scope. For writes restricted to one task,
use the selected-task command below. Keep the terminal running; Ctrl+C stops its server.

Before choosing a task, **Check the workflow before starting** compares the intended
workflow with this review server's startup flags. Choose a new requirement/check/feedback
flow, existing checks with feedback, observations with feedback, or individual capabilities.
The default is read-only browsing and continuation preparation. Missing flags are listed
separately; changing the selection does not grant permissions, run commands or restart the
server. Review suggested flags with the person starting clinx, preserving workspace, task
scope and other options. Inspect active operations before stopping their server.

These presets assume the workspace and sources already exist. First-time configuration,
adding sources and relocating sources remain separate optional capabilities. Native browser
turns additionally require a configured host connection and a reviewed session; an enabled
flag does not verify host access. This view does not inspect configuration validity, source
availability, dependencies, environments or acceptance. Even an entirely enabled selection
is only a startup capability check, not runtime readiness or a recommendation to grant every
permission. Each write and execution keeps its existing review requirements.

Choose a task by title, or enter its known ID. The list reads at most 50 summaries per
page, subject to a 256 KiB content budget. Use Next page or First page to navigate.
Filtering covers only the displayed page, not the whole workspace. Mode and handoff
state are recorded labels, not verified progress or acceptance. Broken or notes-only
records remain visible with their diagnostic; the browser creates no placeholder.

Workspace listing works without configuration. Opening delivery still needs a readable
task and configuration; feedback history can remain readable when those are unavailable.
Each task page carries its ID in its URL and API paths, so simultaneous tabs do not share
a mutable selection. Return to workspace tasks to choose another. Reload retains the
same tab's token; unsaved fields are lost unless that editor's optional draft retention is enabled. A new independent
tab needs a connection link from the connected workbench or its startup output.
Without it, the page offers **Connect to this workbench** instead of presenting task loading.
Listing pages are not a transaction over concurrent changes.

No receipt is automatically selected. Choose a receipt and claim on the task page.
Startup `--receipt` and `--claim` still require a task ID and supply initial defaults.

## Connect an existing project without hand-writing JSON

```sh
clinx review --allow-workspace-setup --allow-task-writes --locale en
```

Start from the intended existing coordination directory. Open **Project setup** from
workspace tasks. The read-only view shows the current configuration and bounded static
command/document candidates, including bounded checkout discovery in an unconfigured
coordination directory. A discovered checkout is a navigation candidate, not a
connected source; effects are unreviewed and readiness is unchecked. Nothing runs.
Choose a discovered project to fill its directory and inspect its input scope,
or enter a directory explicitly. In `clinx open`, project settings can also discover
additional checkouts after initial setup and connect them individually.

Gradle and Xcode inventory candidates also appear here and in the check catalog. They locate task/scheme inspection commands, not runnable acceptance tests. Applying one to a check draft leaves result format and effects unselected; review the actual project before choosing those contracts. Static discovery never invokes the wrapper or native tools. See [inspection bounds](cli.md#static-inspection-before-onboarding).

When configuration is absent and `--allow-workspace-setup` is enabled, the primary form asks
for an existing project directory. **Show files and directories** lists that directory's
immediate regular files/folders without reading their contents or running commands. It requires
the same setup opt-in, authentication and same origin as setup previews; this initial
setup endpoint is unavailable once configuration exists. Registration has a separate
input-browsing endpoint guarded by source registration permission. An explicit
directory may be a sibling or an absolute path.

Choose the files or directories to track; nothing is selected automatically. The bounded list
visits at most 256 entries and returns at most 128 choices. Hidden entries, links and common
root-level generated directories are omitted, and truncation is shown. This is a selection aid,
not a complete inventory, inferred input contract or runtime check. Choosing a folder still
uses the existing fingerprint rules for its contents; nested generated files are not silently
excluded and gitignore is not implicitly applied. Use advanced inputs/exclusions when needed.

Project identifiers are initially filled, while workspace identifier, exact input paths and
exclusions remain editable in advanced settings. Changing the directory clears its old selection
and keeps the previous scope available for reference; late responses cannot repopulate the old
choices. Each source must retain at least one actual input file. Existing configuration is
preserved and offers a direct next action; static investigation details expand on demand.

**Review project setup** resolves roots and reads selected file fingerprints without writing.
Review actual locations and file counts, then **Save project setup**.
The writer rechecks that preview under the existing workspace lock and exclusively creates
`clinx.config.json`. If the selected input includes the coordination root, explicitly exclude
`.clinx` when appropriate so generated locks/operation records do not alter that binding.
Plan source boundaries thoughtfully; local fingerprints are not a complete environment snapshot.

The saved configuration contains only the reviewed sources, an empty context index and no
checks. It neither executes discovered candidates nor installs tools, modifies application
code, creates projects or establishes readiness. Continue with **Record a requirement** when
`--allow-task-writes` is also enabled, then give the task to the existing agent to investigate
actual entrypoints, relevant context and appropriate verification plans.

Setup is independent of task editing, feedback and check execution. It is available only
in workspace browsing, not a fixed-task server. An identical save retry returns the existing
identical configuration without replacement. Different, malformed or symlinked existing
configuration is preserved and blocks setup; this page does not edit an existing mapping.
Use **Source locations** below for reviewed location changes; broader mapping edits remain with the responsible agent.
A lost response does not prove failure: inspect current configuration before changing intent.
Reload explicitly replaces the setup draft. No draft is persisted across navigation.

## Move an existing source to another checkout

```sh
clinx review --allow-source-relocation --locale en
```

From workspace tasks or project setup, open **Source locations**. Select an existing
source ID, enter an existing destination directory and a reason, then preview. The operation
changes only that source's locator for this workspace: IDs, input/exclusion selectors,
context references and check definitions remain unchanged. It does not create worktrees,
move files, install tools, start an agent or execute checks. This independent flag is
available only in workspace browsing; setup/check/task-write flags do not enable it.

The preview resolves both locations and fingerprints the selected inputs, showing file
counts, digests and whether they match. Up to 50 added, removed or modified file/directory paths are listed, with a full change count and explicit truncation. Modified means content or executable-mode change; file contents are not displayed. Digests are folded by default, and the full selected inputs remain bound when the path list is truncated. An unreadable previous directory is an explicit
unknown and does not prevent repair to a readable destination. Unavailable unrelated
source locations and affected checks with missing working directories are shown as gaps;
no readiness verdict is inferred. New inputs must be readable, nonempty and within the
existing fingerprint bounds. Explicit root symlinks are resolved and displayed; symlinks
inside selected inputs are rejected. A destination cannot alias another readable source.

Review the workspace-wide change and select the confirmation checkbox to save. The writer
rechecks configuration bytes, resolved locations and selected inputs under the workspace
lock, then retains exact previous configuration bytes and ownership/mode in a prepared
revision before replacement. Historical tasks, receipts and attachments are not rewritten.
Since a locator is not delivery semantics, matching selected bytes can remain applicable;
changed bytes still stale earlier evidence. This comparison says nothing about unselected
files, dependencies or runtime equivalence. Reprepare execution previews after relocation.

A prepared revision does not prove replacement succeeded. After an uncertain response,
inspect current configuration before retrying; an old config digest cannot replay the write.
The draft remains in the current page on failure, but reload/navigation replaces it. There
is no automatic rollback. As with other local writers, external edits can race the final
comparison/rename, and source snapshots are not atomic filesystem snapshots. If the input
scope includes the coordination root, explicitly exclude generated records such as `.clinx`
where appropriate. Changes to selectors, source IDs or the source list use existing project
tools; this operation does not silently broaden the source map.

## Record or revise a requirement

```sh
clinx review --allow-task-writes --locale en
clinx review feature --allow-task-writes --locale en
```

On **My work**, **New work** expands the composer in place. Choose **Materials and scope**
to open the advanced form described here. In that form, describe the request in one text area
and choose the project scope. A workspace with one source visibly preselects it; multiple
sources require a selection. **Save and prepare delivery** retains the full original text,
uses up to 80 characters from its first line as the display title, and opens preparation in
**AI work** for that same task. Review the connection, scope and permissions before explicitly
starting delivery. Links stay as text and are not fetched on save. No AI analysis,
implementation or check starts when saving.

This initial task has `intake.state: needs-review`, design mode and a scope limited to
clarifying the request. It has no inferred acceptance plan or implementation scope. The
prepared context asks the existing agent to inspect the selected projects and propose scope,
open questions and acceptance criteria while preserving the original request. Use a connected
native session or copy the context into an existing tool. The homepage labels the scope as
needing review. Review and explicitly adopt a current structured understanding on the
requirement page, without transferring its fields manually. This marks retained intake as
reviewed while preserving design mode and authority. Changing the work mode remains a
separate explicit revision; the original text and history are retained.

**I already have a detailed scope** opens the structured title, outcome, scope and constraint
fields. If you already typed original text, saving the authored scope preserves that text as
reviewed intake alongside the structured outcome. Switching forms does not discard it.
The generated task ID remains stable for retries in the open form; advanced fields allow
an explicit ID, constraints, non-goals and recorded permission constraints. Source selection
is not a readiness assessment and does not create a project map or infer affected projects.

On an existing task, open **Task requirement** and provide a reason. Saving uses the
existing task revision operation, preserving the original agreement in history. Bound
context references are editable in **Requirement, design and interface material**. Decisions,
scenarios and verification plans are retained; use their existing tools/editors to revise them.
An incompatible retained plan can prevent a revision. New requirements have no invented
claims or checks, so saving is not delivery verification.

For each optional material reference, choose a source included in this task or the coordination
workspace, enter an existing relative file path and explain why it matters. The form can also
show bounded files found by static discovery (for example a README); selecting one fills a draft
row only. Read the file and confirm its purpose before saving. A discovery item is navigation data,
not a relevance decision, readiness result or automatic reference. Existing references
are loaded unchanged, including unavailable source IDs. For included material, save checks readable regular files using
the existing task binding rules (at most 8 MiB per file, no path escapes or symlinks). Missing included files,
included directories and duplicate references are rejected. This does not upload, copy or display file
contents, fetch URLs, determine relevance or prove that requirements are complete.

References can optionally carry `role` (`requirement`, `visual`, `reference`, `method` or
`derived`) and `use` (`include` or `exclude`). These labels can be prepared with the
task by its author or agent; the browser displays and preserves existing labels
without adding required classification fields. With no annotations, existing tasks
keep their previous binding behavior. An omitted `use` participates like an included
reference. A `derived` role identifies historical material; it does not exclude it
automatically, establish business authority or authorize execution.
A `method` role records method text explicitly selected for the task; it does not install or execute a Skill.

When applicable task or shared references have annotations, exclusions take precedence over includes of the same
normalized location or its descendants, including task/shared-reference spellings.
An excluded location may be absent or a directory; its contents are not opened by
clinx's context reader. Excluding required task/configuration metadata, an entire
selected project root or an explicit project input is a scope conflict, not a way to
invent an empty successful binding. Ambiguous links and path escapes remain errors.
The policy controls clinx's own reads and context packaging; native host permissions
and execution limits remain with that host.

The saved requirement's **System material check** reads metadata for declared material
and direct, supported static image/attachment links in UTF-8 Markdown and HTML. It
reports local bytes, missing files, exclusions, remote or inline content, unsupported
formats and inspection limits. It does not fetch URLs, execute HTML, decode images,
understand visual designs or recursively inspect linked documents. Ordinary local
references that are not image/attachment links are not followed. Dynamic content,
CSS URLs, `srcset`, embedded documents and foreign markup remain explicit coverage
gaps. Use an appropriate existing reader to understand those materials before
making a delivery decision; users need not retype facts the system can read.
A link target containing unresolved template expressions (for example `{{variant}}`,
`${variant}`, or single-brace `{variant}` expressions), including one layer of
URL-percent-encoded delimiters such as `%7B%7Bvariant%7D%7D` or `%7Bvariant%7D`,
is recorded as a coverage gap, never as an inspected local asset, even if a literal
file with that placeholder name exists. Common lazy-loading image attributes
(`data-src`, `data-srcset`, `ng-src` and similar bindings) are also reported as
unresolved; they are not evaluated or used to infer rendered assets. The rendered
target and bytes require separate inspection; ordinary static links remain bound.
Local attachment links whose file-extension dot is URL-encoded once (such as
`design%2Efig` or `spec%2Epdf`) are still classified as attachments and, if
permitted and present, byte-bound to the actual decoded local file. A double-
encoded suffix is not assumed to resolve to the same file. This is a file
identity check, not interpretation of the design or specification.

Static inspection is bounded to 32 declared documents, 128 direct links and 32 MiB
of local bytes in total. Markdown/HTML documents have a 256 KiB parser limit; other
documents and individual linked assets have an 8 MiB limit. A local byte/hash result
does not prove image decoding, visual accuracy, complete material or acceptance.
Where the annotated policy is enabled, included document and supported local asset
metadata contribute to task/continuation binding, so changing only a linked image
can invalidate a previously prepared request. This remains a bounded local snapshot,
not a lock on external edits. The material panel loads separately; a failed material
read preserves the saved requirement and offers **Retry material reading**.
This material-only diagnostic resolves the sources named by its material declarations;
an unrelated selected project being offline does not prevent reading local PRD material.
An unresolved exclusion source or ambiguous relevant project identity still prevents
the diagnostic rather than guessing a partial policy. Ordinary task/continuation
binding and execution keep their stricter selected-project checks; a readable material
inventory does not make an offline project ready.

Ordinary continuation from the overview and sidebar resolves the latest saved focus at preparation
time, rather than embedding the task's original mode in its link. With no readable checkpoint,
the mode supplies the default: design → clarify, implementation → implement, review → verify,
diagnosis → investigate. Explicit stage selections still win; changed inputs keep their existing
review priority. The copy page shows the prepared stage and recorded next step before copying,
or the task outcome when no next step is saved. Long text is excerpted at 160 Unicode code points
with the full text available on demand. When the full context exceeds the inline limit, a separate
bounded summary retains the stage, outcome, saved next step and input-change flag from the same
checked snapshot. It does not restore omitted context or add guidance to the copied locator-only text.
Older responses without that summary do not invent a next step.
Native request review exposes the saved next step separately from any explicit instruction;
changed inputs are labelled. None of these labels asserts that the previous work is complete.

Changes to stage, scenario and feedback in the copy page remain in its local URL and connection
settings link. A changed selection stops reopening a previous terminal operation on reload.
Refreshing still reads current context and copying still rechecks its binding.

The references and their purposes travel with task continuation; current file bytes contribute
to task binding, so changing material invalidates an earlier continuation digest even when it
is outside declared source inputs. Saving does not freeze external file edits. Remove or correct
a broken reference explicitly to repair a task; removing a row never deletes its file. Revisions
retain the previous agreement. Older API callers that omit `edit.context` preserve saved context;
an explicit empty array removes the references. Unsaved reference rows follow the same draft
and conflict behavior as the other requirement fields.

Task writes require `--allow-task-writes`, independently of `--allow-feedback`. A fixed-task
server only revises its selected task. A workspace server can create and revise tasks in
that workspace. Both remain read-only by default; requirement saving executes no agent or project command.
Recorded authority text is not an execution permission grant.

Each submission names the configuration digest read by the form and, for a revision, the
previous agreement digest. Changes detected before the write under the local lock reject
the submission. This is not a filesystem-wide transaction or remote collaboration lock.
A conflict preserves the open draft and requires explicitly reloading before another save;
**Reload and replace this draft** discards that draft. Existing-task edits do not retain
unsaved fields across navigation or reload; new-task recovery is described below. Total JSON request size is bounded to 64 KiB.

An uncertain create can be retried with the same ID and content: identical saved content
returns the existing task, while changed content with that ID is rejected. An uncertain
revision requires inspecting the task and history; an old digest cannot append a second
revision. A confirmed structured save displays its task link and holds Save until reloading.
A confirmed simple intake navigates to continuation for the saved task. Neither submits an
agent turn or automatically retries the write.

New-task entry retains raw text, structured fields, source choices, material references and
the stable task ID in this tab's current review session. Reload reads current workspace
metadata before restoring the draft. Changed configuration is flagged; removed selected
sources stay visible and are not replaced automatically. Draft recovery creates no task.
An unconfirmed create retains and locks its ID, offers the original task link, and prevents
reload from discarding its identity. An explicit retry uses that same ID; it never creates
a new ID automatically. Confirmed saves clear the recovery copy; a failed clear reports the
problem and leaves the saved-task link available instead of automatically navigating.

Recovery is scoped to the browser origin, review token and page/task, not an account or a
team. A new server token or independent tab does not restore it. Private draft JSON is bounded
to 256 Ki UTF-16 code units, with field and collection limits. Invalid records are not applied
or overwritten. Reload/replace can explicitly remove an invalid new-task draft when no create
is pending. A storage failure preserves page text and prevents a new create until its recovery
identity can be retained. Existing-task edits, native approval answers and prepared permissions
are not included in this text recovery.

## Register or revise check definitions

```sh
clinx review --allow-check-writes --locale en
```

Open **Check definitions** from workspace tasks or project setup. This independent flag
allows workspace-wide check registration/revision only. It requires workspace browsing
without a task ID and does not enable task editing, feedback or execution. Add
`--allow-task-writes` or `--allow-checks` only for those separately needed actions.

Choose a new check, or load an existing one explicitly; loading replaces the draft.
Existing IDs remain stable and cannot be renamed or deleted through this form. A shared
check revision affects later runs of every task that selects it and may stale old evidence.
Other configuration fields and check entries retain their original JSON values.

Enter an ID, description, declared source and relative working directory. Enter the
executable separately from each literal argument: spaces and empty arguments are retained,
and no shell splitting or quoting is performed. Explicitly choose side effects and a result
contract. An exit-code check does not prove any tests ran. JUnit checks specify stdout or
report files, a positive minimum test count and optional expected test IDs. File paths are
relative to the working directory; report files may be absent before a future run.

Static candidates can fill a draft's command and source, but applying one clears effects
and result-format choices. Review the displayed discovery diagnostics, original scripts,
pre/post hooks and actual target effects. Candidates are neither registered nor executed
automatically. A label never creates a sandbox or grants target authority.

Provide a reason and preview. The preview validates the definition and resolves the existing
source/working directory without executing a command, probing executable readiness or
fingerprinting all source code. Read previous/proposed definitions before saving. Editing
clears the preview. Saving rechecks the exact configuration-byte digest and resolved locations
under the local writer lock, then replaces only the selected check entry or appends a new one.
The configuration must be readable, regular and owned by the current user on systems with
UIDs. Symlink paths, escapes, changed bytes and invalid definitions are rejected.

Before replacement, `.clinx/config-revisions/UUID.json` retains the exact prior configuration
text, before/after digests, reason and a `prepared` phase. This is a recovery record, not proof
that replacement completed. Interrupted publication can leave it behind. Compare current
configuration bytes with those digests and inspect later edits before any manual recovery;
there is no automatic rollback or overwrite. On systems with UIDs, replacement retains owner/group or fails before publication. It preserves POSIX permission bits,
not arbitrary ACLs or extended filesystem metadata. Existing bounded-file limits apply.

A lost response holds further writes until reload. Inspect current definitions and prepared
records first; an old configuration digest cannot replay a completed change. An unchanged
existing definition creates no new history. Drafts are not retained across navigation.
The local lock coordinates participating writers, not arbitrary external filesystem edits;
a race between the final comparison and replacement is not a filesystem-wide transaction.

After registration, open a task's **Acceptance plan** to select the check. Executing it still
requires a separate current-input preview and explicit execution authorization. Registration
alone produces no test observations, receipts or acceptance verdicts.

## Define an acceptance plan

On a task page, open **Acceptance plan**. With `--allow-task-writes`, enter conclusion IDs,
a default conclusion and the conditions required for each conclusion. Each condition
uses either explicitly selected registered checks or a written external evidence requirement.
A conclusion must have at least one condition; identifiers and all cross-references are validated.

Review each check's actual argument array, source, working directory, timeout, side effects
and result format in the catalog and preview. Only checks within the task's source scope
can be selected. This page does not create check definitions, infer commands from discovery,
change source mappings or establish runtime readiness. When no checks are registered, an
external evidence requirement can still be recorded, but remains unassessed without evidence.

Provide a reason and choose **Preview the plan**, then **Save the reviewed plan**. Preview
reads and validates without writes or execution. Any form edit clears the preview; saving
requires its digest and the inspected configuration/agreement digests. The existing revision
operation archives the original agreement and rejects detected concurrent changes under its
local lock. It preserves task intent, scope, mode, authority, context, decisions and scenarios.
A condition referenced by a retained scenario cannot be removed; update its links through
Consumer scenarios first if that mapping must also change. This form does not remove an entire plan.

A saved plan does not authorize execution or satisfy acceptance. Changed plans can make older
receipts stale. Continue to **Project checks** for a separate execution review, or **Continue
with agent** to pass the current requirements onward. External observations remain distinct
from automatic check results and are not promoted into acceptance by this editor.

After confirmed or uncertain saves, inspect the task and revision history before reloading.
The draft stays visible but further writes are held until reload; an old agreement digest
cannot append a duplicate revision. Reload reads the current saved plan. Without optional
retention, it replaces unfinished fields; requests retain the 64 KiB limit. Read-only servers expose the existing plan
and catalog with editing disabled; enabling feedback or execution alone cannot edit plans.

### Optional plan draft recovery

Enable **Retain this draft in this tab** before leaving to keep incomplete fields, whitespace,
condition kinds and check selections in session storage. The private record is limited to
256 KiB, 128 conditions and 128 selected checks per condition; it is keyed by server session
and task. It includes entered text and check IDs, is not shared or a backup, and does not
carry across a new review server session. Invalid or oversized stored data is not applied or
silently deleted. Storage failure is shown and prevents a save while retention is selected;
keep the page open, retry storage or explicitly turn retention off.

Returning reads the current task first and offers the retained draft separately. Fields are
not automatically restored. Changed agreement or configuration digests require comparing the
current plan and draft, then explicitly acknowledging before applying edits against the
current agreement. Missing or out-of-scope checks remain visible in the draft and must be
resolved before backend validation can succeed. New checks are never selected automatically.
The previous preview is always discarded; restored edits require a fresh preview and save.

Before sending a save, enabled retention records a pending marker. If the response is lost,
reloading displays possible prior success and holds the retained draft for review; it never
replays the write. Inspect current records and revision history, then discard the stored copy
or explicitly use the draft as new edits. A current plan matching the draft does not prove
which request saved it. Applying a reviewed draft replaces its browser copy with a fresh
editing basis; this is not automatic merge or rollback. Confirmed save attempts to remove the
stored copy; removal failure is reported. Discarding storage keeps visible fields and does not
undo a saved task. Read-only mode permits inspection/disposal of storage, not draft application.

## Describe consumer scenarios

Open **Consumer scenarios** on a task. With `--allow-task-writes`, add or revise the actual
entrypoint, preparation/data conditions, ordered steps, observable expectations and recovery.
Select the applicable Web, service/events, dynamic-client, iOS or Android surfaces explicitly.
The form offers one starter for each surface; it fills an editable draft with common fields and
recovery reminders. A starter is scaffolding for review, never evidence, a device/build check or
an assertion about the actual entrypoint. Replace its placeholders with the real target, data,
version, observations and cleanup before previewing.
These selections describe intended paths; they do not discover targets, establish readiness,
execute the steps or qualify a platform.

Under **Execution target and fixture identity**, record identity, revision, environment
and data identity together, or leave all four blank. Partial entries are rejected.
The overview and preview retain missing targets as readiness gaps. These are intended
targets; actual observations and feedback must describe what was observed separately.

Find scenarios by name, ID, entry or target; filter by surface or incomplete targets.
Filters only change visibility and never remove scenarios from the saved draft. Hidden rows
are deselected, and selection controls do not count as record edits. Read-only pages can
still use the filters. Surface and missing-target filters are retained in the URL, so overview
links open the relevant group directly. Search text and batch selection are not added to URLs.

For shared values, select the relevant visible scenarios and expand **Fill shared target
information**. Fill common fields once. Existing values are kept by default; explicitly
choose replacement only when those provided fields should change. Blank inputs never erase
values. The impact summary and field differences update as you type. A change that would
leave a target incomplete cannot be applied; complete the missing fields first. Apply only
updates local drafts. Then provide a reason, preview and save through the existing revision
checks. Clear or apply pending shared inputs before previewing. The save preview expands
only added/changed scenarios, counts retained ones, and lists the full proposed order when
membership or ordering changes. Selection is not approval or evidence.

Cards are collapsible and can be moved up/down or removed. New cards receive an editable
stable ID; existing IDs are read-only in the form. Keep IDs when revising the same path.
Under **Stable identity and acceptance links**, select the conditions the scenario actually
addresses. Unknown condition IDs are rejected. A scenario without links can be recorded,
including on a task without a verification plan, but the preview explicitly retains that gap.
No claims, checks or observations are invented.

Provide a reason and preview the additions, changes, removals, proposed order, steps and
mapping gaps before saving. Editing invalidates the preview. An empty draft explicitly
removes current scenario declarations; the preview lists removed IDs. It does not erase
historical feedback, receipts or acceptance conditions. At most 128 scenarios are supported;
the browser's total request limit remains 64 KiB and drafts are not retained across navigation.

Saving reuses the task revision/history mechanism with configuration, agreement and preview
digests. It preserves intent, source scope, mode, authority, context, decisions and the plan.
Detected concurrent edits reject the save. Confirmed saves automatically read the latest scenarios before editing resumes. If that read fails,
reload before editing; the save remains confirmed. Uncertain writes retain the draft and block
further writes until reload; inspect the saved task and history first. Reload replaces the draft. The local
lock is not a transaction over arbitrary external writers.

Changed scenario meaning or ordering can stale older receipts. Feedback still retains its
original scenario ID, original task binding and recorded state even if that ID is removed.
Inspect changed bindings and reports; this editor does not resolve them. The saved declaration
appears in delivery review, feedback scenario selection and the existing agent continuation.

To change a condition and its scenario references, first add the new condition on the acceptance
plan page, update the scenario links here, then remove the unused old condition if appropriate.
Each intermediate agreement remains validated; the two editors are not one atomic multi-form edit.
Read-only servers allow opening cards but disable editing and target execution.

## Start a selected-task review

From the configured coordination workspace, select an existing task:

```sh
clinx review feature --locale en
```

Open the full URL printed by the command. Keep that terminal running; Ctrl+C stops
its server. The default is read-only. To enable problem reports and feedback updates
for the selected task:

```sh
clinx review feature --receipt .clinx/runs/ACTUAL-RUN/receipt.json --allow-feedback --locale en
```

Use an actual saved receipt, or omit `--receipt` to leave the claim unassessed.
`--claim` selects a declared claim; otherwise the task default applies. Refresh
reconciles only that selected receipt against current declared inputs. It neither
chooses a newer receipt nor runs checks. Choose other evidence on the page; to change
a fixed task, restart with a different ID or use workspace browsing.

`--root` selects the coordination workspace. `--port` accepts 0–65535; 0, the default,
uses an available port bound to `127.0.0.1`. An occupied port fails without stopping
its owner. `--json` prints one startup record with `taskId`, `url`, `allowFeedback`, `allowTaskWrites`, `allowChecks`, `allowWorkspaceSetup`
and `localOnly`; `taskId` is null for workspace browsing. The command remains running. Starting successfully is not a passing
verification result. Do not register this long-lived command as a bounded check.

## Run reviewed project checks

```sh
clinx review --allow-checks --locale en
clinx review feature --allow-checks --locale en
```

Open **Project checks** on a task, choose a declared claim, and **Read current plan**.
The page shows the exact argument arrays, resolved working directories, configured timeouts,
declared local/external effects, source inputs and verification obligations. Reading the
plan executes nothing. A task without reviewed claims and obligations cannot run checks;
continue engineering investigation with the existing agent before adding its real plan.

`--allow-checks` enables execution independently of feedback and agreement editing.
Review the scripts and actual target effects, then select the review/authority checkbox and
**Run reviewed checks**. Checks declared external require the additional explicit external
selection and actual task authority. These controls record intent, not enforced authorization:
commands inherit this server user's OS permissions, environment and network. There is no
sandbox. Only configured checks for the selected claim run; the API accepts no arbitrary argv.

The plan binds the task and referenced context, selected definitions, resolved directories
and declared source fingerprints. The server compares it again under the existing writer
lock before execution. Detected changes reject execution and require another preview. This
is not filesystem isolation: untracked scripts, credentials, tool versions, remote targets and
changes after comparison are not guaranteed unchanged. Explicit source selectors remain
unchanged; exclude generated operation/lock records from project inputs when appropriate.

One check operation can run per owner, across its interfaces; the workspace writer lock also coordinates other CLIs.
A stable UUID and a durable request record are saved before starting. Retrying that ID with
the same input returns the existing operation, including after server restart; changed input
is rejected. The record preserves intended checks, directories, task binding and a reserved
receipt path. Operation records live under `.clinx/review-operations/TASK/UUID/`; each saved
request/result reader is bounded to 256 KiB, and oversized plans are rejected before starting.

The page polls known operation status, showing the current check and recorded execution
results. It retains the ID in that tab when session storage works. After a disconnect, inspect
that ID instead of inventing a retry; known IDs can be entered explicitly. This page is not a
workspace-wide operation history. A different operation owner cannot observe or cancel a prior live
process: without a terminal record it reports **unknown**, even if that process may still run.
A replacement HTTP interface sharing the original owner retains its live inspection and cancellation.
A missing completion record never triggers automatic execution. Inspect the original process,
effects and known receipt before explicitly preparing another operation.

**Request cancellation** aborts the operation held by the shared operation owner. The runner stops its
owned process group, escalates within its existing bound, and retains interrupted checks.
Remaining checks do not start after cancellation. It cannot roll back effects or guarantee
that escaped descendants stopped. Ctrl+C/SIGTERM also requests cancellation, waits for the
owned execution/evidence publication and active local writes, and closes all interfaces of this owner.
Forced termination may leave an unknown operation and a writer lock; inspect the recorded
PID and actual effects before recovery. Closing a browser tab does not cancel execution.

**Finished** means the verification operation returned, not that checks passed. Nonzero exits,
timeouts, interruptions, malformed/empty test reports and missing evidence retain their native
failure or inconclusive meaning. Use **Review this receipt against current inputs** for current
claim reconciliation. The page does not automatically select a passing run, accept delivery,
dispatch agents or grant release approval. Long-lived services are not bounded checks.

## Select and review actual evidence

On **Delivery**, choose **Find matching saved runs**, then click a recorded run, or
enter a known workspace receipt path. Choose a declared claim and **Review selection**.
**Clear receipt** leaves that claim unassessed. The displayed-receipt line distinguishes
applied evidence from draft form input. While a new selection is being read, the prior
snapshot is cleared and its feedback reference choices are removed.

A receipt reference in inspected feedback also offers **Review this receipt** to open that
actual path without copying it. Observer references retain their identity and inspection
result; they are not promoted into receipt verdicts.

Selection is read-only. It reconciles the chosen receipt and its native artifacts against
current declared inputs; stale, failed, mismatched and unreadable evidence remains
visible. It does not run checks, merge receipts, select a newer passing result or grant
approval. A failed request never leaves the older verdict displayed as the new result.

The discovery list includes only version-2 receipts whose full task/context digest
matches the task read for discovery. It does not assess current source or artifact
applicability. Older task revisions and changed bound context are not attributed to
the new agreement; use a known path to inspect them explicitly. Discovery examines at
most 64 run entries, with up to 256 KiB per receipt and a 4 MiB total read budget,
reserving a full per-entry allowance before each read. It reports issues and truncation.
The inspected subset is ordered by recorded finish time; this is not a workspace-wide
newest-run search. Known-path review keeps the existing bounded receipt reader.

Each page sends its selection with its read request; there is no server-wide selected
receipt. Selection is retained in that tab's session storage, scoped by task URL and
server token. Reload re-reads and reconciles it; no verdict is cached as current truth.
Independent tabs and a new server keep their own selection. If storing the selection fails, it still works in the open page but may not survive reload.
Queries are limited to 8 KiB; use the CLI for unusually long receipt/claim selections.

## Use the three views

1. **Delivery:** read the outcome, scenario procedures, selected claim, evidence gaps,
   handoff and feedback. Filter obligations or print the embedded snapshot. Refresh is
   explicit; the page does not continuously watch files or remote targets.
2. **Report a problem:** enter the observed target/build, expected versus actual behavior,
   reproduction steps and reporter label. Select a declared scenario when relevant.
   Save retains the report on this task. It does not start an agent or repair code.
3. **Review feedback:** select a report to inspect its history, current local binding and
   latest evidence references. Append an investigation, next action or reviewed decision.
   A recorded resolution requires current passing references and an actual review of
   their relevance to the reported behavior. The original failure remains visible.

A selected report can also produce an [agent continuation request](feedback.md#continue-with-the-existing-agent), including in read-only mode. Preview and copy it to the intended existing agent task; no agent is launched.

Feedback writes require `--allow-feedback`. Evidence choices include the explicitly
selected receipt and observations in the bounded local index. No evidence is selected
automatically. Use native project tools and `evidence attach` to retain actual artifacts;
feedback controls do not upload files, execute tools or grant release approval. See
[feedback](feedback.md) for full states, reference semantics and history limits.

## Recover from errors and concurrent edits

A new report keeps its generated ID, original timestamp and reviewed task digest across
retries in the open page. Input can be corrected after rejection. If an uncertain prior
save actually succeeded, the same content returns that report and changed content with
the same ID is rejected. Inspect history before resetting the draft or submitting a
new report. Unsubmitted form fields and retry identity are not persisted across reloads.
The task digest is the last displayed local agreement, not proof of a deployed build.

Updates carry the sequence read during selected history inspection. Refreshing delivery
or the index does not silently advance that edit sequence. A conflict requires inspecting
the report again and reviewing the intervening update. An immediately repeated identical
update returns the saved event. A browser disconnect does not prove that a write failed;
read the original report and sequence before retrying or changing content. If an update
was confirmed but its follow-up refresh failed, the UI names the saved report and
sequence instead of presenting it as a failed write.

Switching reports immediately removes the previous detail and holds its editor while
loading. Late responses or errors from an earlier selection cannot replace the current
report. A save that finishes after you switch reports stays associated with its original
report and does not move you back. Its result message names that original report. Overlapping refreshes retain the result of the latest requested refresh.

History can still be inspected through a running review server when source configuration
later becomes unavailable; the main delivery refresh may fail. Starting a selected-task server
requires a readable task and configuration; workspace browsing requires only a readable
workspace path and accessible task directory when present. For a truncated index, enter a known report
ID directly. A damaged history remains an error; the UI does not roll it back or delete it.

## Access and scope

The printed URL contains a secret for that HTTP interface in its fragment. Keep it private. The
browser removes the secret from the address bar, verifies it with a read-only access
request, and retains it in that tab's session storage for authenticated requests.
Reload in the same tab is supported; a new HTTP interface uses a new token, even when it shares
the same operation owner. No workspace data is included in the unauthenticated page shell.
There are no external assets, telemetry or remote requests from this interface.

An unconnected browser or rejected credential opens **Connect to this workbench**.
In a connected browser, explicitly choose **Copy connection link** and paste that link
into the new browser's connection form. The link grants this workbench's configured
scope; use it only in a trusted browser. Copying rechecks access and never renders the
secret in a normal link or status message. The form only accepts a complete URL for
the same `http://127.0.0.1` origin and port, with one valid fragment token. It probes
the fixed local access endpoint; it does not follow the supplied URL or scan ports.

After a restart, use the newly printed connection link. A verified replacement preserves
the page's own task path and navigation selectors, and requires a reload so page-specific
requests use the new connection. Unsaved content is retained until the user explicitly
chooses to reload and continue after the warning. Retained drafts are not deleted.
Keeping the current content permits inspection and
copying; it does not restore write access. After this tab previously verified access, a subsequent rejected request offers **Read retained page (read-only)** even when no form has unsaved edits. This displays only content already loaded in this tab, with submissions and interactive actions disabled; historical checks or approvals may be stale. A browser that never verified access cannot infer permission from the unauthenticated page shell. Storage or clipboard failures remain visible.
No failed action is automatically retried, no submitted operation is replayed, and drafts
are not transferred between tokens. A stopped server cannot serve this recovery screen;
reopen it through its trusted startup entry. This is not account login, automatic browser
pairing or a durable shared session.

Only loopback is bound. Host/origin checks, a request token, bounded JSON input and
restricted browser scripts protect this local surface. They do not provide accounts,
verified reporter identities, a public hosting service or isolation from other software
running as the same user. Do not expose or forward the port as a shared team service.
Use [offline HTML](delivery-review.md) for a reviewed static handoff, or the team's
existing authenticated issue/review system for remote collaboration.

Ctrl+C or SIGTERM closes connections, requests cancellation of owned checks and waits for their evidence and active record writes to finish.
Forced process termination or a machine failure can interrupt publication; inspect
saved history and known effects before recovery. The shutdown closes this owner's interfaces
and stops its own local Codex process, without stopping externally managed hosts.
The UI shares the CLI's filesystem permissions, local locks and non-attested records.
Project commands run only through separately enabled, explicit check execution. The UI does not dispatch agents or make acceptance decisions.

## Continue a requirement with the existing agent

Open the context-copy page (`/continuation`) on any readable configured task, including a new requirement
without a verification plan. Choose the relevant focus; this does not change task mode,
permissions or the contract. The page presents current intent, scope, constraints, declared
project locations, bound task material, relevant reference index and recorded next actions.
Source/context gaps remain explicit. It does not copy referenced document bodies or infer
that requirements are complete.

This is an explicit portable alternative. A link carrying `previous`, `delivery`,
`deliveryContinuation`, `inquiry` or `repair` keeps its exact native work selection and directs
you back to the selected work instead of preparing replacement copy or terminal instructions.
Invalid or repeated selections remain rejected; changing a field or reloading cannot silently
turn them into ordinary work.

Continuation links can select a focus with `#focus=discover`, `#focus=contract`, `#focus=build`,
`#focus=verify` or `#focus=learn`. The selection prepares context for that activity; opening the
link neither connects a native session nor executes work. The copy page puts the current next step
and copy action first. **How to continue and review results** expands the review/copy, work in your
AI tool, and return-to-review guidance. Routine disabled browser-connection text is hidden; loading
and connection errors remain visible. Direct AI work shows request preparation, review/send and result
review; session selection is part of preparation. Review the prepared context and explicitly choose the existing copy,
terminal or configured browser-host path. Preparation does not grant execution authority or change
the task's mode.

Before session selection, the native work page shows the recorded task stage and next step,
or the task outcome when no next step is saved. This lightweight display is returned with the
existing capability read: it does not fingerprint project inputs or assert that the note is current
against them. Preparation still checks those bindings. **Refresh next step** only rereads local
metadata and preserves the chosen session and optional instruction. A failed refresh clears old
guidance; an unreadable newest checkpoint is reported without falling back to an older note.
If the recorded guidance changes while a preview exists, that preview is withdrawn for a fresh
preparation; user text and session selection remain.

After an explicit native preparation succeeds, this tab remembers the selected session, display
name, project, directory and endpoint for that task. The native work page shows **Recheck and
prepare** and **Choose another session**; the context-copy page can offer **Use the last selected
session** without overwriting that choice with its separate terminal fields. A changed endpoint,
moved/unavailable project or invalid memory is not reused. This optional memory retains neither
attachment consent nor focus, scenario, feedback or instructions. Storage failure leaves the prepared
request available. The native work page rechecks the project, session, permissions, code version and
current context before sending; opening either page never attaches or sends automatically.
The browser-host entry carries the chosen focus, scenario and feedback into preparation.
An invalid or repeated focus requires an explicit valid selection before continuing.

If an old follow-up was recorded against a different session, project or host endpoint, the
page keeps that old operation readable and says that it will not be resent. **Check the current
connection and prepare a new round** rereads the current project, capabilities and scopes, then
creates an independent preview without carrying the old predecessor. You still review and
explicitly send the new request. A changed project or session selection must be made explicitly;
attachment consent is not carried over unless you select it again.

Review the continuation, then **Check current context and copy** into the intended existing
agent task. Before copying, the server compares the inspected snapshot with current task,
context, source fingerprints, checkpoint and bounded indexes. Detected changes clear the
stale continuation and require reloading. A clipboard failure selects the freshly checked
text for manual copying. The receiving agent must still re-read original records: snapshots
are not filesystem transactions, remote truth or an authorization grant. Focus `build` does
not override `design`, `diagnosis` or `review` mode. Read private paths/content before moving
the text to another host; inaccessible paths require locating the original project.

This works with the default read-only server and launches no agent or project command.
The equivalent CLI is:

```sh
clinx task handoff feature --locale en
clinx task handoff feature --focus build --json
```

Default output is Markdown; `--json` includes metadata, inspected context and Markdown.
Above 128 KiB of inline context, the result explicitly omits the whole snapshot and supplies
original locators and read-only argv. Evidence/feedback indexes are bounded summaries;
read complete histories and native artifacts when needed. Copying is a portable handoff,
not automatic host dispatch or proof of agent performance.

## Inspect saved observations and original artifacts

Open **Inspect observations** from a task, or follow an observation reference from inspected
feedback. This works in read-only mode. The bounded index retains pass, fail and inconclusive
assertions together; it does not select a newest pass. If the index is truncated, enter the
known observation UUID directly. Index refresh does not refresh an already inspected record.

Select a record to check archive integrity and current local binding. The page separately
shows the observer's outcome, target/revision, observation time, method, limitations, captured
input digests and remote state (`not-checked`). Intact files with changed local inputs are
historical evidence. An unavailable configuration can make local binding unknown while the
archive remains readable. Missing, malformed or damaged records remain visible as problems.
No observation satisfies an external obligation or changes a feedback state on this page.

When local inputs differ, **What changed and what to review** separates source/check
definition changes, task or referenced-context changes, and added, removed or changed
source fingerprints. Expand an item to compare captured and current values. These are
digest comparisons, not a file diff or a deployed-version check; an old aggregate task
digest cannot identify the individual context file that changed. Unknown bindings offer
recovery guidance without inventing a comparison. Keep historical observations and inspect
the affected requirements or sources before deciding what to check again. Reattaching old
files does not revalidate a target. Record a new observation after actually reviewing it.

Each **Verify and download bytes (.bin)** action rechecks the inspected record digest, selected
archived file length and SHA-256 before returning unchanged bytes as a binary attachment.
Changed metadata requires inspecting again; missing or altered archived bytes are rejected.
The original project file is never substituted. A different damaged artifact does not prevent
downloading an individually intact file; the record's overall integrity issue remains visible.
The generic .bin filename prevents serving active markup as a page; use an appropriate local
viewer for the verified file. UTF-8 text with a supported extension (txt, log, json, xml, md,
csv) and at most 64 KiB can also be previewed as literal text. The maximum archived file size
remains 8 MiB. Downloads do not verify remote target identity or consumer behavior.

Observation attachment uses `evidence attach` or the separately enabled capture form below; the inspection page reads existing records and
does not capture devices, upload files or run project commands. A selected-task server is
restricted to that task; workspace URLs carry the explicit task identity. Archive inspection
can remain available through those URLs after task/configuration inputs become unavailable.

## Save an observation with existing local artifacts

```sh
clinx review --allow-attachments --locale en
clinx review feature --allow-attachments --locale en
```

From **Inspect observations**, choose **Record an observation**. The independent
`--allow-attachments` option permits reading the explicitly selected local files for preview
and archiving them for opened tasks. It does not enable task edits, feedback writes, checks
or device execution. A fixed-task server remains restricted to its task.

Enter the observer, actual observation time in the browser's local timezone, method,
target/device/host, observed build/revision, outcome, summary and limitations. The preview
shows the UTC timestamp that will be stored. Pass, fail and inconclusive are explicit observer
assertions. Select actual related acceptance conditions; a task without a plan must acquire
one through the plan editor before capture. No condition is invented or automatically selected.

Observation capture and feedback reporting also offer optional observed environment and
data identity fields. Use nonsecret identifiers and versions. Preview, inspection and
offline review retain these values; missing fields read as not recorded. No comparison
with the declared scenario target attests remote identity or changes a verdict. Opt-in
feedback draft recovery retains the fields, and earlier drafts restore them as blank
while preserving the original submission ID and context without replaying requests.

Add 1–8 existing, nonempty regular files relative to the coordination workspace or a declared
task source. Each may be at most 8 MiB, with 16 MiB total. Symlinks, escapes, undeclared sources,
unknown conditions, duplicate file references and future observation times are rejected.
This is a local path form, not a file upload or device collector. Clean private content before
capture. Do not include generated `.clinx` state in declared source inputs when those writes
would alter the intended binding. The server uses its existing filesystem permissions.

**Preview files and observation** reads the files, compares current task/source bindings and
shows exact sizes and SHA-256 digests without writing. Editing invalidates the preview.
**Archive this observation** rechecks the preview, then rereads inputs and bytes under the
local writer lock. Detected drift rejects the write. A stable lowercase UUID is displayed
before saving. Its new archive directory is reserved exclusively; existing or interrupted
archives are never overwritten. Metadata is published after file copies, so an interrupted
archive cannot be represented as a completed observation.

A confirmed or uncertain save holds further writes. Open the displayed UUID to inspect the
saved record; missing metadata can mean an interrupted archive or no completed write. Inspect
that original directory before deciding what to do. There is no blind retry, deletion,
automatic recovery or feedback resolution. **Reload and replace this draft** creates a new
UUID and discards the previous draft; do not use it to bypass an uncertain outcome without
first checking the original UUID. Navigation does not retain unsaved drafts.

Current local bindings describe capture-time inputs. Copying an old log now does not prove
it came from those inputs or the declared target. Saving any outcome does not satisfy external
obligations, alter a claim verdict, resolve feedback or grant release authority.

## Continue in a native terminal session

The continuation page can also prepare a **Codex** or **Claude Code** command for an
explicit existing session UUID. Review the context, select the host, enter the UUID,
and choose **Prepare terminal command**. **Recheck and copy command** checks the
same local context again. Run it in your macOS/Linux interactive terminal; preparation
and copying do not start a host. The selected CLI must already be on that terminal's PATH.

The equivalent read-only CLI preview is:

```sh
clinx task continue feature --host codex --session 12345678-1234-4234-8234-123456789abc --json
```

The returned command includes `--run`, an operation UUID, a context digest and a
`--launch-digest` binding the host, session, operation, task/source and exact adopted
resource context. New terminal launches require both digests. Adopted resources
are checked again before dispatch; archived methods cannot authorize a new launch.
Fixed methods are text and references, not automatic native Skill invocation. Running
it reserves that operation, archives a private continuation and rechecks the context
before invoking `codex resume UUID PROMPT` or `claude --resume UUID PROMPT` with literal
arguments and inherited terminal I/O. The prompt locates the archive; requirement text
is not placed directly in process arguments. The native host must read the archive and
current original records under its own permissions. The host retains authentication,
model, tools, hooks and permission settings. No bypass flags, new session, automatic
latest-session selection or additional source access is requested by clinx.

Use the intended session UUID from the native host. The adapter does **not** establish
session existence, ownership, current activity, effective permissions or project binding.
Check these in the host before running. Different operation IDs and other native clients
are not coordinated. Declared task mode constrains the continuation text; it is not a
host sandbox. The terminal remains interactive and may execute the host's configured
hooks or tools. Native transcripts remain in the host; clinx records process exit only.

Operation records live at `.clinx/host-operations/TASK/UUID/`. Inspect a known UUID
from the page or without configuration:

```sh
clinx task host-operation feature --record 12345678-1234-4234-8234-123456789abc --json
```

A prepared command has no saved operation until run. A reserved operation without a
terminal result is **unknown**, including while another process is active. The same
operation ID never starts again, even after a failure or missing result. A changed ID's
input is rejected. Re-read native history and effects before reloading context and
preparing a new operation. Interrupted or escaped processes are not inferred stopped.
Inspection verifies request/result identity and the archived continuation bytes; it does
not verify native history or current task evidence. An exit code of zero is not acceptance.
`--run` rejects `--json` and noninteractive input/output; use read-only operation inspection
for machine callers. Windows launch, automatic native-session discovery, browser dispatch,
streamed native turns and cross-client coordination remain outside this adapter.

CLI syntax was checked against [Codex CLI reference](https://developers.openai.com/codex/cli/reference)
and [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference). Installed
versions and actual account/session compatibility must be qualified in the target environment.

## Find a native session by project

Start review with `--allow-host-read` to enable the continuation page's explicit
**Read matching sessions** action. Loading the page only reads declared directory
options; it does not start a native process. Choose the task workspace or a declared
source. Codex discovery starts a temporary `codex app-server --stdio` from PATH,
initializes it, requests one page of at most 25 matching sessions, then closes it.
The query requests the state database only, without rollout metadata repair. Native
startup may update its own logs/cache. No account, thread-resume or turn API is called.

```sh
clinx review --allow-host-read
clinx task sessions feature --host codex --source service --json
```

Omit `--source` to use the task workspace. The UI **Use this session** action fills
its UUID; it does not resume it. Source selection is carried into prepared terminal
continuation through `--source`, and the recorded native process cwd is that resolved
directory. The archived continuation stays in the task workspace. Reading other sources
or the archive still requires the native host's existing permissions; no access flags
are added. Switching hosts or directories clears the selected UUID and prepared command.

Returned titles are displayed literally. `notLoaded` and `idle` describe the temporary
reader's view; another native client may still be working. The list does not prove
ownership, access, current task identity or readiness. Active, unknown-status and
non-interactive records are not selectable through the list. Queries filter exact
working directories and CLI/editor/app-server sources, exclude archived sessions and
cover one page; an empty page does not prove no sessions exist. **Next page** uses the
returned cursor; CLI callers pass it with `--after`. Refresh to restart pagination.

The reader has a 15-second response deadline, 4 MiB stdout and 64 KiB diagnostic
budgets, and 1 MiB per-frame bound. It rejects malformed protocol, mismatched directories,
duplicate IDs and task/source changes during reading. Unsupported host versions fail
without a scan-and-repair fallback.

Claude metadata uses the official local Agent SDK `listSessions` interface. Select
an already installed, trusted SDK package directory explicitly; no SDK is installed
or looked up automatically. For example:

```sh
clinx task sessions feature --host claude --source service --claude-sdk /path/to/node_modules/@anthropic-ai/claude-agent-sdk --json
clinx review --allow-host-read --claude-sdk /path/to/node_modules/@anthropic-ai/claude-agent-sdk
```

The SDK runs as trusted local code in a bounded subprocess without inherited API
keys or Node runtime overrides. It may internally read session transcript head/tail
metadata; clinx requests no messages, exports only exact-directory UUIDs, user-set
titles and timestamps, and does not export first prompts or automatic summaries.
Worktrees and programmatic sessions are excluded. Missing/mismatched directory
identities are omitted, duplicate identities are refused, archived sessions are
not selectable and activity is always unknown. Pages use bounded offset cursors,
not a frozen session inventory. The package directory is selected at startup, never
by an HTTP request. Manual UUID entry remains possible.

This is metadata and terminal continuation, not browser Claude turn execution.
No automatic global scan, transcript copying or cross-client coordination is
implemented. Explicit browser turns use the separate opt-in Codex socket workflow below.

Protocol reference: [Codex App Server](https://developers.openai.com/codex/app-server).

## Continue an existing Codex session in the browser

The canonical **AI work** entry (`/work`) always opens the native work page, with a connection
entry for the current requirement when AI is not connected. Existing `/agent` links still work,
and `/continuation` remains an explicit copy/terminal alternative that preserves native-bound
links. To enable browser turns against an existing endpoint, opt in
with both `--allow-host-turns --codex-socket /absolute/private/host.sock`. This does
not start a Codex server or daemon. The endpoint must already be a canonical Unix
socket owned by the current OS user, with no group/other access, symlinks, whitespace
or URL delimiters in its path. Socket device/inode identity is retained and rechecked;
replacement requires an explicit owner restart. No TCP endpoint is accepted. Browser-supplied sockets require the separate
`--allow-host-setup` workflow above; the default does not accept them. `--allow-host-read` remains independent.

Add `--allow-host-create` to the same command to offer **New session and prepare**.
It creates a dedicated session in the selected task workspace or declared project on the
configured native endpoint, then prepares the existing review-and-send flow. Creation
uses the host's settings without overriding model, permissions or instructions; native
initialization/hooks may run. No work turn starts until the reviewed send action.
Opening the page or discovering sessions never creates one. This is a separate opt-in:
`--allow-host-turns` alone continues to support existing sessions only.

Before contacting the host, clinx saves a creation request under
`.clinx/browser-host-sessions/<task>/<id>/`. Repeated IDs return the existing record,
including uncertain outcomes, rather than recreating a session. Source/task changes,
wrong-directory responses and disconnected or malformed results cannot produce a ready
selection. The browser retains the pending identity before submitting; storage failure
prevents creation. After a lost response or refresh, **Inspect creation result** reads
that record without creating, attaching or sending. If creation cannot be confirmed,
refresh the session list and explicitly select the intended existing session. Recovery
is local to this workspace and tab, not cross-device team coordination.

After the creation request is reserved, connection or source failures before the dispatch
marker are recorded as **not-created**.
The page offers **Reconnect and create session** after reading that matching terminal
record. This explicit action rechecks current capability, endpoint and selected directory,
then uses a new creation identity; request text remains in place. A refresh first requires
rereading the result and never retries automatically. Raw failure details are collapsed.

A durable dispatch marker is written before attempting `thread/start`. A lost response,
missing terminal record or malformed post-dispatch result stays **unknown**, with **Find
existing sessions** instead of a retry action. Record/dispatch conflicts cannot authorize
retry. Older created/unknown records without the new dispatch field remain readable;
they cannot establish a safe pre-dispatch failure.

For a newly created session, the workbench keeps its original connection and the native
settings returned by `thread/start` until the first work turn. Some native versions cannot
resume an empty session before it has saved history. The first preview identifies these as
creation-time settings; it does not claim to reread them through `thread/resume` or lock other
clients. Thread identity, working directory, idle status, task/source context and checkout are
still checked before sending. The preview expires after five minutes, but preparing it again
can reuse the held empty session. A confirmed pre-dispatch refusal also keeps that connection
for another explicit preparation. At most eight new sessions can await their first turn;
further creation fails before dispatch. The first acknowledged turn transfers the connection
to normal work tracking. Native disconnect or final owner shutdown releases unused connections without
recreating a session. A creation receipt records what happened then, not present availability.
If an empty session has disappeared, inspect existing sessions before explicitly creating a
replacement. Known missing-history errors have a recovery message; arbitrary native error
text is not echoed, while other rejections identify the method and error code.

This optional adapter uses the experimental app-server/WebSocket protocol. Compatibility
with a locally observed version does not establish production support, model access or
successful delivery. See the protocol's support status before adopting this adapter.

Protocol: [Codex App Server — thread/start](https://learn.chatgpt.com/docs/app-server).

Before preparing a session, you can enter what you want done in this turn, up to 8,192
characters. Leaving it empty uses the bound task context. The request is part of the reviewed
preview and, on submission, the saved operation and continuation archive. Editing it invalidates
the preview; it does not change the task's mode, scope or native permissions.

### Explicit task-adopted Skills in an ordinary native turn

The ordinary task work page offers an advanced entry to the manual native turn. Expand **Explicitly select Skills (optional)** and read the task's adopted methods. Select at most eight exact Skill snapshots, not names from an unbound global registry. No selection is implied by adoption, installation or discovery. The reviewed preview displays the name, version and native path. Changing the selection invalidates it. On send, the owner rechecks the task, active provider, complete local image and native discovery in the selected directory, retaining the original operation even when the send is refused or unconfirmed. The typed `skill` input accompanies the ordinary `turn/start` text. The record's `nativeSkills` describes the reviewed request, not observed model behavior. No automatic inheritance into subsequent or delegated work is provided, and continuous native Goals and specialized purposes use their separate workflows. These checks cannot lock other clients or writers throughout native execution.

The native work page has three phases: prepare work, review and send, and follow progress.
The initial optional instruction is folded by default; no text is needed to continue the bound task.
A restored nonempty draft or an uncertain submission opens the instruction for inspection.
At desktop widths, the request disclosure and session picker sit side by side. Project names lead the
picker; full directories remain available in a disclosure and in the sending review. Preparing a
request collapses the initial form and shows the exact prepared instruction, destination session,
project directory and linked working stage before execution permissions. Session identifiers and
complete context remain available on demand. **Edit request** returns to the corresponding initial
or follow-up draft and invalidates the preview without losing text; prepare the changed request
again before starting it.
The request and follow-up forms use their own inline draft notices; the duplicate global unsaved-change overlay is hidden so it cannot
cover the send controls. Draft retention and navigation protection remain active.
After reviewing the displayed task, destination and permissions and stopping simultaneous input
from other clients, select **Start work** once. This explicit action confirms and sends that
prepared request; there is no separate confirmation checkbox. The review reminder stays beside
the action. Preparation still requires an explicit session connection and may run native
setup/hooks; opening the page does not attach a session, send work or approve native requests.

While connected, the latest retained AI commentary is shown directly above pending requests; earlier updates remain in disclosures. A truncated update is labelled, and a failed read or a different operation clears it. Pending requests replace the generic running status with a response count. Command approvals lead with the reason and working directory; the complete command is keyboard-scrollable within a bounded area. Proposed future rules remain available in disclosures and are not applied here. The single-request decision buttons stay together in a sticky action bar. These changes do not add approval choices or infer completion from AI commentary.

Command approvals keep actual network and filesystem scope visible, including supplied
unrecognized scope values. Host identifiers, parsed action hints and native option metadata
expand under **Host details**. Proposed future command and network rules share a disclosure
whose summary says they are not applied here. Command text, reasons and file diffs are not
rewritten or interpreted as safe.

**Permission response records** is a read-only disclosure for this operation. New approvals
retain protocol identities, digests of the original parameters and omitted fields, and a
small set of boolean/count metadata. Command, reason, path, network destination and proposed
rule text are not archived. Digests support comparison with an original; they are not
encryption and cannot reconstruct its scope. A recorded choice, a socket-send attempt and
native application remain distinct: native application is always unknown in this local
history. No request or response is replayed. Old operations without summaries explicitly
report missing history. Reads check format, bounds, identity and digest bindings; a failed
check makes the affected history or response unavailable. These unsigned local files do not
prove freedom from modification: changes that preserve valid structure and bindings may be
undetectable.
This is neither authenticated team approval nor a complete audit of granted access.
The disclosure preserves its open state during same-operation refreshes and clears on a
different operation or read failure. Full scope still requires the original native request.

The progress status exposes **Stop this work** while connected, without opening advanced recovery.
It interrupts the entire native turn, including other clients' input; it is disabled while status
is unreadable or interruption has already been requested. Recovery retains the original operation
identity; a failed submission is read again rather than automatically replayed.

1. A first visit without a remembered session, operation or pending submission automatically
   reads session metadata from the configured endpoint for the selected available project.
   Changing project also reads its metadata; **Refresh sessions** retries explicitly after a
   failure. A missing project, disabled native work or invalid link does not initiate discovery.
   Remembered operations are read instead, and remembered sessions still require explicit
   preparation. The query uses exactly the task workspace or declared source as cwd. Each page has at most 25
   interactive CLI/editor/app-server sessions and a next-page cursor. This query
   requests the state database only, does not resume sessions and does not start a
   temporary metadata process. Empty or `notLoaded` results do not establish global
   inactivity, ownership or a complete inventory. Choose a session by its displayed name:
   **Use and prepare** for an idle session, or **Attach and prepare** for an unloaded session.
   Both actions prepare explicitly; attachment may run native setup/hooks, so check the session
   and stop input in other clients first. A known UUID and manual attachment remain in advanced
   settings. Active, unknown-status and explicitly non-interactive sessions are rejected.
2. Preparation reads and attaches the selected session without permission/model overrides or
   requesting transcript turns. Inspect the returned model,
   sandbox, approval policy/reviewer and full continuation. Common fields are displayed
   first; expand the complete native settings as needed. Preparation sends no turn,
   but attachment may run native setup/hooks. The selected connection remains open for
   five minutes and is reused on submission. A replaced, expired or disconnected
   preview cannot submit; prepare again. Reloading the page does not restore a preview.
3. Review the task/settings and stop simultaneous input from other clients, then select
   **Start work** once. Current context, source binding and native policy are checked again. An immutable
   operation reservation and continuation are written before `turn/start` is attempted.
   Submission requires the held session still to be idle; it never reloads it implicitly.
4. Follow bounded native events, answer non-secret questions or allow/decline/cancel a
   **single** command/file request. There is no session grant or automatic approval.
   Command approvals show command or terminal input, cwd and any supplied permission scope
   before the original-request disclosure. File approvals show proposed paths and readable
   diffs only when a retained `item/started` file item matches the current task, session, turn
   and pending item. The approval parameters themselves contain no diff. Missing, malformed,
   truncated, completed or mismatched items cannot borrow another operation's changes.
   Limits of 64 file entries and 1,200 displayed lines per file are explicit; original retained
   details remain available. These are host-proposed changes, not verified current files.
   Refreshing a description preserves the approval controls, reply state and open details.
   While the same question remains in the current page, progress refreshes preserve your typed
   answer; offered choices can fill it for you. A failed status read keeps those answers visible
   but disables replies. Use **Read status again**; replying resumes only after the same operation,
   turn and request are read successfully. Answers are not durable drafts and are not restored
   after a page reload. A sent or uncertain reply stays protected from repeat submission even
   after another read: inspect native state instead of resending it.
   Unknown request types and secret questions receive an unsupported error, with no
   permission/answer granted; use the native host for the resulting failure or next action.
5. In **Work output**, read the returned work summary and expand file patches or the
   turn-wide diff. Then use **Review this work’s results** to review task checks,
   observations and feedback. Host statements and native `completed`, `failed` or
   `interrupted` states are not verification or acceptance verdicts.

Common approval and file-access settings use readable labels; unfamiliar values direct you to the full, unchanged native configuration. These labels describe host settings, not verified operating-system isolation.

The send preview also shows the selected working directory's Git branch and commit. Explicit
preparation and submission use bounded, read-only Git plumbing; static discovery and initialization
never run it. Linked worktrees and nested source directories resolve through Git. Missing Git,
no commit, unreadable or changing metadata is shown as unavailable. The observed repository,
worktree metadata directory, branch and commit are bound to the preview and rechecked before
sending; a change requires a new preview. A detected checkout change is saved as not-started without sending a turn; its text remains an unsent draft and its pending submission marker can be cleared by reading that intact result. A lost response alone cannot clear it. The operation retains that snapshot, labelled as
recorded rather than current when reopened. Older operations remain readable without it.
This does not verify uncommitted files, the requirement's intended branch, deployed code or
acceptance, and does not lock Git against changes after the last read. An unavailable version
is not a match; review the directory yourself before sending. No branch is switched or fetched.

For a held, matching preview, submission first reserves the reviewed request and continuation
before checking mutable task inputs, source binding and native state. A pre-send refusal is
therefore saved as not-started; rereading it after a response loss or restart does not resubmit.
Reservation or terminal-write failure remains unresolved. A missing, replaced or disconnected
preview still cannot submit. The browser prevents sending a locally expired preview before
creating a pending submission marker; text remains available for preparation.

Refusals record the failed pre-send phase: context, source, predecessor, host, checkout or local record. The page explains that phase in the selected language, with the original error in expandable details. This diagnostic cannot label a submitted or unknown turn as safe to retry.

An intact not-started result shows its original request in a single recovery form. **Prepare
this request again** rereads the operation and capability, keeps its session/project/context,
and prepares current inputs under a new operation ID. You can edit the text first; a request
without additional text stays without invented text. No turn is automatically replayed; review
the new preview and explicitly select **Start work**. Later edits to this operation's draft are preserved.
The empty-output warning is hidden for verified not-started records without output; unknown or
damaged records retain their inspection path and do not gain this recovery shortcut.

The work page keeps output and the next action prominent. Output limitations and additional
review links are expandable; integrity failures remain visible. Restoring a saved operation
clears the initial session-selection hint so it does not compete with the current state.
When a confirmed submission clears its matching draft, the initial composer folds so
the current work is easier to follow. Later unsent edits and uncertain submissions stay
available. Subsequent polling preserves the reader's choice to reopen the composer.

After a readable terminal operation, ordinary work without a special proposal or investigation
purpose can continue without restating the next step. Additional instructions are optional;
an empty field is omitted rather than replaced with invented user text. Choose
**Prepare the next step** directly under the output. The page rereads the original operation and current capability,
then reuses its session, source, focus, scenario and feedback with freshly prepared context.
It retains the preview and one explicit **Start work** action; there is no automatic dispatch or
implicit loading of an unloaded session. Unknown, active, pending or unverifiable operations
cannot use this shortcut. Changed instructions or late reads invalidate preparation.
The prepared continuation locates the checked original request, result and retained output,
and directs the AI to preserve the original user constraints and verify effects before continuing
unfinished work. An empty field neither revokes earlier limits nor repeats the earlier request
as a new command. This is continuation guidance, not a new execution policy or proof of completion.
New request records keep a server-derived, chronological list of exact earlier user-request
IDs and digests. Repeated empty continuations retain that list; preparation and submission
recheck its original request files and task/session/project binding. The list is limited to
32 sources and a 1 MiB request-read budget. A legacy record without this list requires bounded
recovery of its explicit predecessor chain (up to 32 hops); missing, changed, conflicting or
over-budget records stop preparation instead of silently discarding constraints. No constraint
text is extracted or turned into a new instruction, and these references do not cover native
messages outside the archived continuation chain.
Investigation, requirement understanding and work-item proposals retain their distinct
scope and input rules.
To investigate the latest report's remaining questions, use that report's continuation action;
a native predecessor reference alone does not carry its findings as a new investigation reference.

The new operation keeps a link to its immediate predecessor. The link reads that operation
in place; **Return to the later work** restores the later record. The new operation stores an
explicit predecessor ID and a digest of the reviewed request/result and any applicable
native-history reconciliation. A fresh browser or review restart can recover this one-step link from the saved operation without replaying work. Before
preparation and submission, the predecessor must remain readable and match the same task,
session, source, working directory and configured socket path. A changed or unknown result
requires inspection again. A missing predecessor hides its shortcut and reports the problem;
the current operation's own result remains readable. Independent turns do not infer links
from timestamps or a shared session. Displaying the immediate predecessor does not recursively
scan ancestors; preparing a continuation uses the bounded request-source checks described above.

Initial AI instructions and followup text are retained in this tab's current review session,
scoped by task and operation. Reload restores text after the selected operation is read; it
never restores an approved preview, native permission or automatic send. A successful send
removes the submitted recovery copy. Before submission, the operation ID is retained with its
text. If the response is lost, restoring the origin shows a link to that operation and holds
the shortcut against submitting the same text again; read and continue the retained operation.
Editing the draft does not remove that pending identity. Reading a matching, intact terminal
result or a verified native-history reconciliation clears that marker; submitted text is removed,
while later edits remain unsent. This does not resend the text or restore an approved preview.
Malformed storage is left untouched;
explicit clearing preserves text already on the page and cannot discard a known pending send.
Storage failure blocks sending until recovery can be retained and shows a visible error.
Selection, the return-to-later shortcut and legacy links remain tab-local navigation. This is
not a complete native conversation, durable cross-device draft or shared team history.
Switching records only reads them; it never replays or retries work.

There is no native atomic idle-and-submit guarantee. Another client can start work
between inspection and submission; `turn/start` may steer that active turn. Local
serialization only covers this operation owner and its interfaces. Do not use concurrent clients on the
selected session. Interrupt targets the acknowledged native thread/turn and can affect
other input joined to that turn. Page closure or closing only an HTTP interface does not
cancel work. Final owner shutdown records unfinished native work as unknown and disconnects
without sending a turn interrupt. It also stops a local host it owns; an externally managed
host is not killed.

Records are private local files at `.clinx/browser-host-operations/TASK/UUID/`:
request, continuation, optional native acknowledgement, one-shot reply/interrupt
reservations, terminal result and bounded returned output in `output.json` when retained.
Replies do not archive question answers. The ID is retained in tab storage before HTTP
submission. A missing result, lost acknowledgement,
transport error, unsupported protocol or stream-budget failure stays **unknown** until its exact
outcome can be reconciled. Read that operation and inspect native history/effects; never assume
it did not run. The same ID is never dispatched again, including after restart or a not-started result. A new ID
is a new action and requires a fresh preview. No host idempotency is assumed.

Returning to the native work page reads the operation remembered in this tab; an explicit
operation link takes precedence. This restores the recorded view, including any verified saved
reconciliation. It does not query native history, reconnect the session, prepare or resend work,
restore a preview, or infer completion from missing records.
**Recover or inspect existing work** remains available to look up a known operation or reread
its status, including after a failed read.

### Check an unknown native result

Open the original operation and choose **Check native result** when the original AI endpoint
is connected. The action requires an intact saved acknowledgement identifying the original
thread and turn, unchanged request bindings, and the same private socket identity. It is
available when this connection is not owned by another active operation. Merely opening or
refreshing the page does not perform this native check.

The check reads thread metadata and bounded turn-history summaries. It does not attach or
resume the thread, set a goal, send work, answer an approval, or interrupt a turn. A verified
completed, failed or interrupted turn is saved in a separate immutable `recovery.json`.
The original `request.json`, acknowledgement and `result.json` remain unchanged. The new record
binds that observation to the original request, acknowledgement, previous result, socket,
thread, turn and directory. Conflicting or damaged recovery records keep the effective state
unknown while the original records remain inspectable.

A missing acknowledgement, changed socket, unsupported history method, missing or still-running
turn, inconsistent pagination, read failure or timeout leaves the outcome unresolved. A
restarted review owner can check a surviving host through its original socket. A restarted host
that has replaced its socket identity cannot be automatically claimed, even at the same path.
The query is bounded to eight pages of at most 50 summaries, a 1 MiB history-response budget
and a 20-second observation window after connection. It never assumes that an absent turn did
not run.

After a successful check, review the retained output and actual effects. For eligible ordinary
work, **Prepare the next step** and the results page's continuation route use a basis that
includes the saved reconciliation. Preparation rereads the original records and current
permissions; starting still requires an explicit action. Missing or partial output stays
missing or partial. Reconciliation does not reconstruct final progress, create candidates,
satisfy a check, accept the result, renew a delivery budget, or resume a lost automatic owner.
New continuous deliveries use the dedicated native Goal route described above. This ordinary-turn
reconciliation action does not create, resume or migrate a goal.

### Review retained output

The output panel also records the project directory, checkout version and task context used
before submission. **Compare current inputs** performs an explicit read of the current declared
workspace binding and task handoff against that submitted context. It reports the context as
matching, changed or unavailable and reports directory movement separately. A matching context
is not a code diff, a successful patch, a current Git snapshot or acceptance; this check does
not read the current Git state or monitor later edits. A changed context can be expected after
code or requirement edits and should trigger a fresh review before interpreting the archived
output. The comparison is read-only and bounded to the selected operation and task.

Saved output binds completed messages returned by the host, `fileChange` records and the
turn-wide diff to the specific request, session and turn. Reopening that operation after
the owner process restarts restores the available archive for read-only review, without starting work.
File changes retain the host's `completed`, `failed`, `declined` or `inProgress` status;
displaying a patch does not mean it was applied successfully.

Use **Find a file** to filter recorded paths, including rename destinations, and select a
host-reported status when investigating failed or declined changes. Repeated paths in distinct
change records stay separate; the count describes records, not applied files. Filters persist
when output grows within the same operation and reset when switching operations.

Opening a file or aggregate diff builds a line view with addition/deletion markers and old/new
line numbers from complete standard unified hunks. Incomplete, inconsistent or unsafe numeric
ranges receive no inferred line numbers. The structured view displays at most 800 lines per
patch and labels omitted lines; **Recorded patch text** retains the available raw text.
Truncation of the archived text is labelled separately. Paths and code are literal text and
never file access or executable links. Unchanged polling preserves the inspected view.

These diffs are not a comparison against files currently on disk and may omit changes made
by commands. They do not establish exclusive AI authorship. Missing, truncated or damaged
output is not evidence of no changes: inspect native history and actual effects. clinx does
not archive reasoning or all raw messages; the complete history remains with the native host.

The native WebSocket transport is bounded to 1 MiB frames, 256 KiB outbound messages,
8 pending RPCs and 15 seconds per response. A turn stream is limited to 4 MiB, with
at most 8 pending supported requests and a bounded recent-event view. The live stream and
pending questions are not restored after the owner process restarts; replacing only its
HTTP interface preserves them. Saved records and available output
remain inspectable even when current task configuration is unavailable. Claude browser
turns, cross-client locking, shared team identity and real-agent comparative gains remain
unqualified. Protocol fixture tests do not establish actual project delivery success.

Protocol: [Codex App Server](https://developers.openai.com/codex/app-server).
Unix WebSocket transport: [ws client API](https://github.com/websockets/ws/blob/master/doc/ws.md).

## Find agent work from the task overview

The task overview lists saved browser and terminal native operations and links directly
to their inspection pages. Opening a link reads that operation; it does not resume a
session, replay a turn, approve a request or interrupt work. Explicit native actions still
require their independent startup capability. The overview and workspace capability
labels include native browser actions when enabled.

A connected operation held by this operation owner can show its pending request count.
Its card links to the existing approval/question interface. While a listed connection is
live and the document is visible, the index refreshes every three seconds; focus and the
refresh button also read it. Failed refreshes hide old operation cards. Saved operations
from another instance have no inferred live state: without a terminal result or a matching
saved native-history reconciliation they remain unknown, even if they may still be running.
A saved reconciliation identifies its recorded terminal outcome; it does not prove current
host connectivity. Completion and process exit are separate from the selected claim's
acceptance result.

The index checks request/result/acknowledgement identities, request digests and any saved
reconciliation binding. It does not inspect continuation bytes or project applicability,
or query the native host; open the record for archive inspection. Corrupt, oversized,
mismatched or symlinked metadata is shown as an issue rather than success. Discovery works without current workspace configuration.
It inspects at most 64 entries per operation type, at most 64 KiB per metadata file and
8 MiB total. A partial index is explicitly marked; ordering is by creation time only among
listed entries, not a complete latest-history search. A live operation omitted from the
index receives an inspection link through its issue entry. No operation is selected as
acceptance evidence or automatically dispatched from this index.

## Read logs and test reports from a selected run

The evidence tab can list stdout, stderr and test reports declared by the selected
receipt. Open a file to verify its complete saved SHA-256 (up to 8 MiB), then preview
its first 64 KiB as literal UTF-8 text or download unchanged bytes with a `.bin`
filename. Larger previews explicitly show retained file size and the displayed
prefix size; an incomplete UTF-8 character at the boundary is omitted. A changed
suffix rejects even the prefix. Markup is not rendered. Empty output remains empty;
truncated process output is labelled separately from preview truncation.

**Read JUnit failures and skips** is a separate, read-only action on each archived
file. It verifies the entire retained file (up to 8 MiB) and parses that complete
UTF-8 report with the same strict JUnit validator used by checks, even when the
text preview shows only 64 KiB. It displays this file's counts and up to 20 failed
and 20 skipped cases, with failure/error/skip messages as literal text. IDs are
limited to 1,024 characters and details to 2,000; omitted cases and shortened text
are labelled. Duplicate identities, malformed XML, invalid UTF-8, inconsistent
counts and incomplete execution are rejected without partial case lists. Truncated
process stdout/stderr cannot be used for this view; original bytes remain readable.
Empty or all-passing reports do not establish a passing command or business result.
This navigation covers one file, does not change saved observations or verdicts,
and is also available through the original-operation reader after a plan changes.

Matching TypeScript diagnostic lines in the displayed prefix are grouped by file
and error code (up to 20 groups). The incomplete final line is excluded for partial
previews. Counts describe matching output lines, not distinct defects, executed tests,
the unseen remainder, or a root-cause assessment. Other output stays available verbatim.
No check, native turn, feedback update or acceptance decision runs when reading.

Only canonical `.clinx/runs/UUID/receipt.json` records matching the current task
agreement and referenced context are readable here. Source drift alone does not
hide historical logs; current applicability remains in the delivery assessment.
A revised agreement, missing context, invalid receipt, changed file, path escape,
symlink or oversized file is rejected. Inspect older agreements locally. Downloads
recheck the inspected receipt bytes and task binding before and after reading;
there is no fallback to current project files. Local hashes are not attestation.

Changing the selection or refreshing hides previous file content and invalidates
pending reads. Failed or late responses cannot restore another selection's logs.
This is an authenticated local review capability, available in read-only sessions.

To inspect logs after a plan or referenced document changes, open **Project checks**,
load the original operation from its history or known ID, then choose **Read original
operation files**. This separate reader checks the saved request's task ID, operation
ID, run ID, claim, task digest and check definition against the receipt. It pins both
request and receipt bytes for subsequent file reads and repeats those checks before
and after reading. It does not weaken the evidence tab's current-task binding rule.

The historical reader labels whether the current task/context matches, changed, or
cannot be compared. This comparison is not source applicability or acceptance. A
removed claim or missing referenced file does not erase original operation ownership.
The current workspace configuration and task definition must still be readable; runs
without a matching saved review operation still require local inspection. Corrupt,
oversized, mismatched or symlinked records are rejected. Local records are not attestation.
Switching operations clears old files and ignores pending responses. Preview limits,
literal rendering, diagnostic grouping and archive hash checks are the same as above.
Opening historical files does not rerun commands, change feedback, rewrite evidence,
or make a previously supported conclusion apply to revised requirements.

The selected-run file list also supports drafting a problem on the same task. It
retains the inspected receipt digest and fills only empty descriptive fields.
Review the draft and supply actual target/reproduction facts before saving. Draft
references and their original task basis survive evidence refreshes; changed
reference bytes are refused on save. See [feedback](feedback.md#draft-from-an-inspected-check).

## Return from native work to task review

An inspected browser or terminal operation now offers links to its recorded feedback, task evidence
selection and project checks. The feedback link comes from the saved operation input, not an editable
preparation field. Operations without a recorded feedback selection have no inferred report link.
The task overview also shows recorded feedback links in its bounded native-operation index.

These are read-only navigation steps. A completed turn, process exit or unknown result does not select
a receipt, run checks, reopen or resolve a report, or establish acceptance. Choose applicable evidence
and inspect the actual consumers. An unknown operation still requires checking native history and known
effects before further work. Changing the inspected operation or failing to read its state clears stale
operation navigation.

Within an authenticated local review session, `/#feedback=REPORT` opens the selected report and
`/#view=evidence` opens evidence selection; workspace task URLs use the same fragments. Invalid,
duplicate or conflicting selectors do not inspect arbitrary reports. A user changing views while the
initial task snapshot is loading keeps that choice. If the overview fails, a valid feedback link can
still read its retained history; history alone does not enable writing. A missing report remains an
explicit error, with no fallback to another report. These links are not public share URLs or credentials.

The task overview shows a bounded surface declaration line for Web, service/events, dynamic-client, iOS and Android. It counts declared scenario surfaces and labels them as navigation facts; it does not turn declarations into executed coverage or platform readiness.

## View scenarios and observations together

Open **Scenarios and observations** from the task overview. This read-only page groups
bounded observation metadata by the recorded scenario ID, independent of the selected
claim. Filter declarations by Web, service/events, dynamic client, iOS or Android.
The view distinguishes explicit recorded associations, unassigned records with overlapping
conditions, and observations naming scenarios no longer present in the current task.
Pass, fail and inconclusive assertions remain visible together; no newest pass is selected.

For explicitly associated observations, the page compares the current scenario's declared
target identity, revision, environment and data identity with each observation's recorded
values. Differences and missing context appear beside the result; expand the comparison
to read both values. A known difference remains visible even if another field is missing.
Missing declarations and legacy observations without environment/data never count as equal.
Unassigned candidates and former scenarios are not compared against an inferred target.
This is literal metadata comparison, without normalization or remote verification: equal
values do not establish applicability, artifact integrity, actual runtime identity or acceptance.
The view neither rewrites historical records nor hides conflicting results.

Counts cover listed metadata only. An empty group does not prove a scenario never ran,
and a nonempty group does not prove current coverage. Reused scenario IDs and changed
steps require historical review. Index issues and truncation remain visible; open the
observation page to inspect a known UUID outside the index. Click an observation to check
its archived bytes and local binding, or **Record an actual observation for this scenario**
to open the capture form. Capture still needs `--allow-attachments` and explicit input.
Refreshing this page runs no checks, writes no records and makes no acceptance decision.

## Continue from a selected scenario

From **Scenarios and observations**, choose **Continue work on this scenario**.
The continuation page retains the selected scenario ID and shows its path, expected
results and related metadata. Review the complete continuation, then copy it, prepare
a terminal command or use the explicitly configured browser host. A changed selector
clears the old preparation; navigation to the browser host carries the current selection.
A direct scenario link does not restore unrelated feedback from an earlier selection.

Copying and native submission recheck the prepared binding. Changed steps, expected
results or other task inputs require preparation again. Operation inspection retains
the recorded scenario and links to its current continuation; a removed scenario needs
historical review and is not silently replaced. These actions add no platform execution
capability or permissions. Actual host-driven work and downstream verification remain
separate from preparing or sending a continuation.

## Run a related claim from a consumer scenario

“Inspect related project checks” on a scenario card opens the execution page with
that scenario selected. The claim list includes only claims sharing its declared
conditions. A scenario with no mapped claims shows a gap; it does not select an
unrelated default. Existing agent-operation check links also retain their scenario.

The preview shows the declared path and target, related checks, additional checks
in the same claim, and scenario conditions outside that claim. Execution still runs
the **complete claim plan**. Association does not prove semantic coverage; a command
does not automatically perform scene steps, connect a device or validate its target.
External-only conditions still need their existing observation workflow.

The selection is bound to the inspected input digest and rechecked under the writer
lock. Changed selectors, declarations or declared inputs reject old preparations.
An operation archives the original scenario declaration. Reusing its ID inspects the
same operation after restart or scenario deletion, never replays commands. The receipt
retains claim-level semantics; no scenario acceptance is inferred. Execution remains
opt-in with the existing command review and external-effect authority checks.

Changing the scenario clears prepared commands; late preview responses cannot restore
an earlier selection. The saved operation restores its original selection on reload
unless an explicit scenario link is supplied. Inspect previous effects before preparing
a new operation. A result link can open a separate actual-observation form; no observation
is created merely because checks finish.

### Read execution results without losing context

The execution page keeps claim scope, extra checks, uncovered scenario conditions,
commands, directories, declared effects and external-observation requirements visible.
Scenario steps, input lists, detailed result expectations and the full condition list
expand on demand. Keyboard users can toggle each disclosure with its native summary.

After an operation is inspected, a compact summary links to its records. Recorded pass,
fail and inconclusive counts remain separate from incomplete execution and claim acceptance.
Failed, interrupted and uncertain checks appear before successful checks, with reasons open.
The full operation stays available. Scenario actions return to continuation or a separate
actual-observation form; opening either does not run an agent or create an observation.

If inspection fails, the page clears the previous displayed results and receipt action,
marks state unconfirmed, and keeps the operation ID for another inspection. This does not
establish that the process stopped. Refreshing successfully restores the same operation;
no new operation or automatic replay is created.

### Carry an executed check into feedback and continuation

Each readable check result offers **Prepare feedback from this check**. The link
retains the operation ID, check ID and the receipt digest inspected on the execution
page. Opening it reads the original operation and receipt, displays recorded execution,
result and reason, and prepares no report automatically. A changed receipt, mismatched
run/task basis or missing check is rejected.

**Recheck and add to draft** reads the receipt again before adding its pinned reference.
It fills empty title, actual-result and expected-condition fields while preserving user
text and existing drafts. A conflicting draft basis or uncertain prior submission is
not replaced. Very long reasons stay in the original receipt with an explicit pointer
in the draft. Actual target, revision, reporter and reproduction remain user supplied.
An operation's scenario is preselected only when this check maps to one of its conditions;
an additional check does not inherit the operation focus. This is declared association,
not semantic coverage or device execution.

Review and save the feedback on the original task, then use its existing continuation
entry. The report's recorded failure and pinned receipt travel with that continuation.
Artifact integrity and current applicability need separate review; the metadata preview
does not establish either. Receipts must match the current task agreement and context;
historical agreements still require local inspection. Read-only review can display the
preview but cannot add or publish feedback. No agent is started by this path.

### Recover an earlier project-check operation

On the execution page, expand **Find this task’s earlier operations** and choose
**Read saved operations**. This opt-in read lists task-scoped request/result metadata,
including original claim, scenario and operation/run IDs. Selecting a row freshly
inspects that exact operation and retains its original request identity. Its operation
link works after reopening the review page; open the new server's authorized review
URL first. History reads and links do not run commands or grant execution authority.

Only an operation held by the current operation owner with matching archived request metadata is
shown as live. Another HTTP interface sharing that owner can inspect and explicitly cancel it.
A record without a terminal result is **unknown** when the current owner does
not hold it; this does not mean stopped, safe to replay or cancellable by a new owner.
Recorded completion is not acceptance. The index does not read receipts, inspect
processes held by other owners, or establish artifact integrity/current applicability.

Discovery reads at most 64 directory entries and 4 MiB of request/result bytes, with
a 256 KiB bound per file. Sorting covers listed records only. Truncation and malformed,
foreign or linked entries are reported; an empty list does not prove no operations
exist. Use a known ID for records not discovered. A failed refresh clears the previous
history list, while separately inspected operation details keep their own identity.

A completed nonzero JUnit command can now retain fresh report files and complete diagnostic counts. The execution view still shows command failure even if the report contains only passes. Report errors keep counts unavailable, while readable fresh reports remain available in the selected receipt. A timeout or interruption does not establish complete results.

### Compare compiler diagnostics

Open **Compare compiler diagnostics** from the task overview or test-comparison page.
Choose the same check on both sides and explicitly select each archived output file.
The first parser supports plain TypeScript `tsc --pretty false` error output: located
`file(line,column): error TSnumber: message` headers, global errors, and indented message
continuations. Blank lines are ignored and CRLF is decoded as LF. No tool is auto-detected;
other formats, colored controls and unrecognized top-level text are refused. Each file
must be valid UTF-8, at most 8 MiB and at most 5,000 diagnostics. Interrupted executions,
truncated stdout/stderr and corrupt archives are refused. An empty file requires a recorded
exit code of zero; at least one side must contain a supported diagnostic.

The comparison matches the full literal file, error code and message with duplicate counts,
ignoring only header line/column. It does not normalize checkout paths or infer the same
root cause. Counts distinguish added, removed and retained occurrences. A grouped identity
can have fewer or more occurrences; positions remain available for inspection. At most
200 identities are returned, changes first, with 10 positions per side. Shortened text and
omitted rows/positions are explicit. Search covers returned text only; counts cover the
complete selected files, not all output streams or every check. The initial filter shows
changes only.

Historical task changes require the original operation binding, as for test comparison.
Recorded exit codes, failed check observations and changed task/source/check definitions
remain visible. Fewer diagnostics, an empty selected file or identical messages do not
establish a passing check, current applicability, semantic correctness or acceptance.
This read-only view does not run the compiler, rewrite archives or create test cases.

### Recheck the original verification scope

**Review check plan** and **Run project checks** from a selected result retain that
receipt, claim and digest, as well as an explicit scenario. The page reads the current
command plan for the original claim instead of falling back to the task default.
The original recorded checks and a return link stay visible. Changing scope requires
**Choose a different scope**; an unavailable original scope is not silently replaced.
Opening or refreshing the page does not confirm or execute commands.

The preview binds both current inputs and the original selection. Starting rechecks
those bindings; a replaced original, changed inputs or mismatched scope requires a
new review. The operation retains the selection and reloads by its own ID. Its result
shows the original and recheck outcomes, a return to the original result, and links to
compare the two archived reports. An unreadable original is shown as unavailable;
it does not erase the independently readable new result or imply an improvement.

### Compare recorded test results

From a recheck result, **Compare test details** carries both exact receipt selections,
the original operation binding when available, and the check ID. If each recorded
check declares exactly one complete JUnit report, the page selects those configured
archives and reads their comparison automatically. It never guesses from a file suffix.
Multiple reports, incomplete results or a missing report require an explicit file choice.
Compiler diagnostic comparisons always require a file choice. Changed linked receipts
or operation bindings are rejected. A deliberate file choice is never overwritten by a
late automatic selection.

The comparison opens with changed cases; report paths and operation IDs are collapsed.
**Back to recheck result** returns to the selected new result. For another pair, expand
**Reports and run selection**, choose operations or current-task receipt paths, read
the indexes and select one complete report for the same check on each side.
The read-only page verifies full archived bytes and historical operation bindings;
it neither runs commands nor updates acceptance. It shows pass-to-fail, fail-to-pass,
skip/resume, added/removed and unchanged statuses by full case identity. Removed and
skipped cases are not passes. Zero-test reports, file wrappers, incomplete executions,
ambiguous IDs, changed selections and corrupted archives are rejected.

Counts cover both selected files; at most 200 rows are returned with transitions
first. Search/filter apply to returned rows only. Long displayed IDs are shortened
with their full identity hashes. The page shows differing task, definition, check and
captured source bindings, plus sources changed during execution or lacking a final
digest. These are recorded facts, not current applicability. Matching IDs and bindings
do not prove equal assertions, environment or test data, or establish that a code
change caused an improvement/regression. Separate report files are not automatically
merged into a complete suite. Selection changes and failed reads clear old results;
late responses cannot restore another selection's comparison.

### Repair and recheck from the result

The shared result editor can explicitly delegate up to three repair/check rounds within a cumulative twenty-minute budget when the original work and trusted local check plan are available with `--allow-checks`. It continues only after complete, current and confirmed failed checks; uncertain results, changed scope and exhausted limits stop further dispatch. The current round and its exact result remain visible, and an explicit stop retains unconfirmed interruption until the native host or local runner confirms its outcome. Single-round repair/recheck, repair only and record only remain available. No problem is automatically accepted or closed. See [bounded repair continuation](feedback.md#continue-after-confirmed-failed-checks) and [local check authority](feedback.md#run-the-selected-local-checks-after-repair) for the exact boundaries.

### Comment on a recorded code change

Expand a file in **Work output** and choose **Comment on this change**. The workbench
rereads the exact operation, archived output digest, file-change item and entry. Describe
the problem; expected behavior is optional. **Submit and repair** records the problem
and starts the exactly associated original implementation session when its scope and
permissions remain valid. **Record only** saves without starting work. The file path and
recorded diff travel with the problem; no operation ID or separate report form is needed.
The author label remains an unverified local reviewer.

The same editor appears beside result observations and declared scenarios. A historical
observation derives its original work from its own recorded check association; the page's
currently selected AI operation is never substituted. A scenario declaration is labelled
as such, not as an observed runtime target. Sources without verified original work can
still be recorded, but cannot use the direct repair shortcut.

These are ordinary feedback records on the original task. Inspection and continuation
include the structured `codeReview` origin and an excerpt of at most 8,192 characters,
with truncation labelled. Paths are display data and are not opened. A reported patch
is not proof of current code, successful application, exclusive authorship or acceptance.
Comments attach to a file-change entry, not a verified current line range. Live unarchived
or aggregate-only output has no code-comment shortcut.

The current problem draft and original submission identity are retained in this browser
tab, scoped to the current workbench connection. Reopening restores them without writing. A lost or unrecognized response
is recovered by reading its exact report or repair ID; no automatic repeat submission or
new identity is created. The saved report remains readable even if its source later disappears.
A replaced source cannot create a new report under the old selection. Storage failure
preserves the visible text and prevents a new submission whose recovery identity cannot be
retained. This is local tab storage, not a shared team draft or durable backup.

Only an exact refusal that confirms no report or repair was recorded unlocks editing and
source refresh. An ordinary error status does not establish this. If the problem was saved
but repair is confirmed not started, an explicit continuation link keeps the same problem,
feedback version and original work for a new settings review. Unknown work has no resend action.

Repair progress is read from its persistent intent and original native operation. A missing
reply, lost owner or unknown native state does not allow replay. Native approvals use the
existing progress view. A completed turn is not a verified fix, an automatically closed
feedback report or business acceptance. See [feedback](feedback.md) for source semantics
and resolution requirements.

## Follow up an uncertain check operation

After inspecting an operation, **Review effects and follow-up evidence** offers a
read-only index and a link to capture an actual observation. The capture link selects
the original operation ID; explicitly inspect it before previewing an attachment.
It does not fill in an observed target, outcome or acceptance conditions.

The index reads at most 64 entries and 256 KiB of observation metadata. It separates
links matching the original request from links whose request digest differs, reports
unlinked observations, partial indexes and unreadable entries, and never chooses
the newest passing record. Open a record to inspect archive integrity and local
applicability; request matching alone does not establish either. Selection changes,
read failures and stale responses cannot restore the previous list.

This workflow preserves evidence around the original operation. It does not query
a platform, authorize or run a retry, cancel remote writes, or infer completion from
a follow-up observation. Keep actual query commands and their permissions in the
project adapter. Record missing identity, unconfirmed effects and query limitations
explicitly. The workflow currently links local project checks, not agent turns or
terminal continuations.

## Register another existing source

Start workspace review with `--allow-source-registration`, then open **Sources** and
choose **Register a new source**. Enter an unused source ID, an existing directory,
explicit input files or directories (one relative path per line), optional exclusions,
and a reason. These are literal paths, not glob patterns. Preview resolves the directory,
fingerprints the selected files, and rejects duplicate IDs or directories that resolve
to an existing source. Reuse that existing source ID instead.

Review the directory, file count, selectors and exclusions before saving. Changed
configuration, directory resolution or selected bytes invalidate the preview. Saving
preserves existing checks, task files, permissions and previous configuration bytes;
it does not run commands, create a checkout or install dependencies. Registration is
separate from `--allow-source-relocation`, `--allow-workspace-setup` and execution
permission, and requires workspace mode without a task ID.

Tasks with an explicit source list keep that list. Select the new source in the task's
requirement editor when it belongs to the work. Historical tasks with implicit all-source
scope must first record their explicit sources; registration refuses to expand their scope.
Other missing sources remain visible gaps; registering a source is not a readiness or acceptance verdict.
After an uncertain save response, reload and inspect the source ID and configuration
history before taking further action; do not blindly replay the write.

### Inspect actual project changes

Temporary Git-read failures are distinguished from confirmed project or branch changes, unavailable Git data and a missing original baseline. A temporary file-read failure offers **Retry this file read**, retaining the same operation, snapshot and file selection; each retry rechecks their identity. A changed snapshot requires refreshing the list. Neither action sends AI work, runs engineering checks, changes branches nor fabricates a missing pre-work baseline. Git metadata children retain a three-second limit each; this is not a three-second limit for the whole inspection.

From a selected AI work record, choose **Read / refresh current changes** on the
work page or results page. This explicitly compares current regular files under
the recorded project directory with the Git commit recorded before submission.
It covers terminal-written files as well as native patch operations. It includes
pre-existing and other contributors’ changes and does not attribute them to AI.
The comparison is not an acceptance decision or a before-turn dirty-file snapshot.

Search the changed-file list and open a file to inspect its unified diff. Wide
layouts show the file list beside compact code lines; narrow layouts provide a
return-to-files action. Current file comparisons and archived native diffs are
labeled separately. The list and file read are bound to the original operation, current task/source
binding, repository, branch, baseline and file snapshot. Changed inputs withdraw
the old patch and require refresh. Work without a recorded Git baseline, moved
sources and changed branches cannot silently acquire a different baseline. A
newer commit on the same branch remains visible in the compared-version details.

No project commands, hooks, clean/smudge filters, text conversion, external diff
drivers or remote fetches are used. Git metadata enumeration disables filesystem
monitor hooks. Baseline objects are read through an owned temporary bare Git
view without the source repository’s configuration or remotes; this also avoids
lazy fetches on older Git. Text diffs use owned temporary operands. The source
files, index, native work archive and verification receipts are not changed.

The view excludes ignored untracked files and the coordinating workspace’s
`.clinx` records. Symlinks and submodules are not traversed. It compares raw file
bytes, so Git attribute conversions are not applied; staged-only content is not
reviewed. Inspection is bounded to 20,000 paths, 128 MiB per scan and 8 MiB per
file; it reads twice to detect concurrent changes. The list displays at most 500
changed entries and labels truncation. Text previews allow 256 KiB per side, a
1 MiB patch and 800 displayed rows; the complete retained patch can be expanded.
Binary, non-UTF-8 and oversized previews remain explicit. Each Git read has a
five-second bound. These reads are not a filesystem lock or ongoing monitoring.

The comparison stays in the page; it is not an archived AI patch and does not
replace the existing comments bound to archived host output. No read starts an
agent, reruns checks, changes permissions or occurs during discovery/initialization.

### Associate checks with AI work

New browser AI work records retain the reviewed task binding. Their reviewed continuation includes
an argv example for `clinx verify ID --run --work UUID --json`; the work ID is supplied by the
workbench so the user does not need to copy it. The generated argv uses the running
Node executable and this installation’s CLI entrypoint rather than an ambiguous PATH command. Choose the intended `--claim`, and preserve the
existing task and external-action authority. The example does not run checks or grant permission.
Plain `verify --run`, native commands and older work records remain unlinked.

The CLI reuses the existing recorded execution service and waits for the attempt. Before running,
it requires the exact original work request, intact continuation, a confirmed native turn, matching
task agreement and current project location; recorded Git branches must still match. It inherits
the work's explicitly selected scenario. Source code may change within that branch; its current
bytes are fingerprinted by the verification runner. The CLI returns the ordinary receipt/verdict
plus the execution ID and work reference. Failures and interruptions remain ordinary check records.
This is an explicit local relationship, not attestation of who ran or authored the checks.

Entering results with a work selection and no explicit execution/receipt reads the bounded execution
index (64 attempts, 4 MiB) and follows only matching work ID and request digest. The most recent
recorded start time selects the linked attempt, including failures and attempts without a receipt.
Equal start times, incomplete indexes, mismatches or unreadable records require explicit selection;
there is no fallback to an earlier passing result. All returned linked attempts remain in the API;
the page shows up to eight in the expandable history. It does not infer a missing attempt from an
AI message, select an unrelated run, execute commands or promote business acceptance.

Explicitly selected older results remain selected when refreshed or browsing scenarios. **Return to
latest linked attempt** resumes following the work's checks. The automatically derived execution is
not saved as a manual browser selection. A changed work request, selected check or linked history
withdraws the assessment during reading. Known operation links still allow inspection when the
bounded history is incomplete. Current diffs and this verification association remain independent.

### Record a scenario review

Results can retain an explicit human conclusion for the selected business scenario:
**Reviewed for handoff**, **Further work needed**, or **Not enough evidence to decide**.
The task-write option controls saving; read-only sessions can inspect existing records.
Open the review materials, choose a conclusion, enter the reviewer and rationale, and
explicitly select the observations used. No conclusion or observation is preselected.

The handoff conclusion requires a complete declared target, at least one selected
passing observation, and every selected observation must have intact archived files,
matching local inputs and all four matching target fields. Relevant active feedback,
unreadable histories or incomplete indexes block this conclusion. Review and acknowledge
all listed historical failures using the separate acknowledgement control; the failed observations remain unchanged. A selected
engineering receipt is pinned by path, claim and raw-file digest and must be current,
readable and not failed. It can still contain unresolved external conditions: the human
scenario conclusion does not satisfy those conditions or change any machine verdict.

Each immutable record retains its scope, original request, input and source fingerprints,
observation and feedback inventories, inspected records, and predecessor digest. Source,
task, target, observation or feedback changes require review again. This version binds
the full task inventories conservatively; even another scenario's inventory change can
make the old review historical. Review status is read as each scenario opens. Only a
current accepted review matching the displayed snapshot can replace the historical-failure
navigation with **View this scenario review**. The observation history remains visible.

One draft is retained per task and browser tab. Reloading does not submit it. An uncertain
save keeps its original request and identifier; **Inspect previous save** reads that exact
record, including in read-only sessions or when the results summary is unavailable.
An absent record may still be in flight. Retrying requires an explicit unchanged submission.
After an error response and an exact absent-record read, an explicit edit can retain the
original identifier and recheck the materials. Concurrent changes require a fresh read;
no newer review or positive observation is selected silently.

The reviewer is self-entered local metadata, not an authenticated identity. These records
are neither whole-requirement acceptance, team approval nor release authorization. They
do not execute checks, update feedback, or mark the task complete. History is bounded to
256 records, 256 KiB per record and 4 MiB per scenario; observation inspection has a
128 MiB cumulative artifact budget. Incomplete or damaged history cannot expose an earlier
positive decision as current. These checks are read-time observations, not continuous
monitoring or a filesystem transaction.

### Continue unresolved investigation after a choice

The manual continuation in the advanced details prepares another investigation with the
exact report reference and original question selection when follow-up, access or conflict
findings, changed inputs or citation gaps remain. With native investigation enabled,
saving explicit business choices rechecks the report in place; it does not navigate to
manual preparation, dispatch work or start/restart a bounded delegation. Other workbenches
retain the existing preparation navigation after a confirmed save. When
none of these investigation conditions remain, a requirement-proposal investigation
prepares an updated requirement understanding with the exact report reference; other
investigations prepare ordinary work. This does not adopt the updated proposal or send it.
Failed or in-progress reads disable preparation links until the result has been read again;
historical findings and unsent decision drafts remain visible.
