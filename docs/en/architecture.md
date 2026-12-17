# Architecture and boundaries

[简体中文](../zh-CN/architecture.md)

This page is the implementation boundary reference for maintainers and integrators.
For normal use, start with [the first-task guide](cold-start.md) or the
[CLI reference](cli.md). The sections below explain ownership, saved records,
input binding, execution semantics, and known limits.

## System objective

clinx helps an agent deliver the requested engineering result within the user's authority
and the project's constraints. Progress markers—finishing a stage, writing a record,
calling a tool, or reaching agreement between agents—do not establish that result.
The result must preserve existing obligations, support recovery where required, and be
reported honestly. Only then does it make sense to optimize investigation and execution cost.

The design connects four boundaries:

1. **Input:** the user request and decisions, current source and the project's normal
   entrypoints. It identifies whether this run ends at a reviewable proposal, an
   implementation, integration evidence, release readiness or an observed release.
2. **Investigation:** the requested journey, existing readers and writers of changed
   meaning, and the lifecycle of affected state and effects. Navigation tools produce
   candidates; source, contracts and runtime observations establish meaning.
3. **Decision:** consequential choices retain their basis, old and new treatment, a
   rejecting observation and any unresolved boundary with the dependent action held.
4. **Feedback:** implementation evidence or an independent source challenge returns a
   counterexample to the same proposal or change. The affected decision is corrected and
   rechecked; reusable learning returns to its existing owner.

Portable Skills own this procedure. Projects own their source facts, commands, tool
bindings and acceptance. The host owns conversation, goals, agent execution and enforced
permissions. The optional CLI preserves bounded continuity and evidence without deciding
semantic completeness. Evaluation compares observed outcomes and total cost under
controlled conditions; it does not reward a prescribed transcript or tool count.

## Ownership

```text
User request + existing project
          |
          v
Host agent + clinx-delivery Skill -----> existing code/browser/enterprise tools
          |
          +---- optional CLI
                  |-- task contract + revision history
                  |-- static command/docs candidates (no execution)
                  |-- local Skill ownership, updates and recovery
                  |-- checkpoint + focused context index
                  `-- check execution -> observations -> applicability -> claim
```

The delivery Skill directs engineering attention. Independent knowledge work uses
`clinx-knowledge`; delivery learning and knowledge work share the same ownership,
retrieval and revalidation rules. Useful findings return to maintained tests, tools,
decisions or guides, where the next task can find and recheck them. Code-intelligence
indexes are optional, replaceable navigation aids, not authorities for intended behavior.
See [knowledge work](knowledge.md).

The CLI contains no model calls, provider
SDK, conversational planner, environment installer or automatic phase progression.
Enterprise adapters are project-owned command/procedure configurations, not plugins
that must implement a universal corporate API.

`inspect.ts` owns static discovery. It reads bounded files in explicitly selected
roots without importing them or executing package scripts, Maven or shell probes.
Candidates and diagnostics are not persisted configuration or readiness verdicts.
The agent inspects the real procedure and decides whether an action is needed and
authorized. See [inspection semantics](cli.md#static-inspection-before-onboarding).

## Team and personal work

The optional collaboration layer has four distinct owners:

| Owner                    | Contract                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Team service             | Shared goal snapshots, delivery responsibility, exact candidate references, feedback and member decisions               |
| Local workbench          | Explicit project associations, local candidate mappings, sourced feedback adoption and existing native-host entrypoints |
| Native host              | Conversation, planning, internal agent organization, tools and execution permissions                                    |
| Existing project systems | Authoritative requirements, code review, CI, artifacts, environments, release and their original evidence               |

The team service never configures or dispatches agents. Responsibility is an
append-only collaboration fact: a proposed handoff retains the previous owner
until the target member accepts. Releasing or accepting work does not stop an
existing execution. An external business-source identity is separate from the
original local-task reference and cannot be silently rebound.

Local bridge modules retain the exact connection, member, requirement version,
task binding, event digest and candidate mapping. Mutation intent is saved before
a single remote POST. A missing response or receipt remains unknown; inspection
queries the original identity without replay. Feedback adoption preserves the
original authenticated actor and never invents a native continuation. Only an
intact exact native candidate mapping can enter the existing result-feedback
preparation flow. Other feedback prepares the ordinary handoff.

The local HTTP adapter applies the existing bearer, Origin, admission and
capability boundaries. Team writes, task changes, feedback writes and host
execution are separate capabilities. A task-scoped route checks its retained
association before remote inspection or mutation. Neither a member's “addressed”
statement nor candidate acceptance promotes a check result or execution permission.

See [the team workflow](team-workflow.md) for the user journey and
[the service contract](team-service.md) for administration and HTTP boundaries.

## Repository layout

The clinx source repository is not the workspace template for a user's application.

```text
clinx/
  skills/clinx-delivery/    portable instructions and progressively loaded references
  skills/clinx-knowledge/   knowledge entry and canonical shared knowledge/navigation rules
  src/                     optional CLI implementation
  bin/                     executable entrypoint
  npm-shrinkwrap.json      one dependency lock for development and CLI distribution
  schemas/                 generated JSON Schemas; models live in src/schema.ts
  templates/workspace/     optional files for a user's coordination workspace
  examples/                runnable, completed synthetic examples
  evals/                   raw tasks, preparation and evaluator-owned acceptance checks
  test/                    regressions for clinx and its examples/evaluators
  scripts/                 build, documentation, package and release checks
  docs/en/                 English user guides
  docs/zh-CN/              corresponding Chinese guides
  .github/                 repository CI and dependency updates
  clinx.config.json         this repository's self-check configuration
  clinx/tasks/project/     this repository's self-check agreement
  dist/                    generated CLI build, not maintained source
  artifacts/               local release candidates, ignored and never published implicitly
```

`examples/` shows how completed pieces work; `evals/fixtures/` supplies unfinished
inputs for an independent delivery exercise. Keep evaluators and solutions out of
candidate task inputs. Neither directory contains production qualification results.
Root README, contribution, security and changelog files remain standard repository
entrypoints. Each Skill is self-contained. Shared knowledge references are maintained in
`clinx-knowledge` and synchronized into delivery with `npm run skills:sync`; the build
rejects divergent copies. Host-specific display metadata does not change the method or
require that host.

## User workspace

`review.ts` owns the opt-in loopback HTTP surface over delivery and feedback; `review-ui.ts` renders its isolated browser controls. An explicit task stays fixed at startup; a receipt/claim supplies the initial default. Each page can explicitly choose other evidence through read-only requests. Without a task ID, `review-tasks.ts` provides bounded workspace navigation; each task URL retains its own request scope. Feedback writes remain opt-in for the fixed task or browsed workspace and reuse the same validation and locks. Project check execution is separately opt-in; this local surface does not authenticate team members; see [local review](local-review.md).

`workspace-definition.ts` reuses configuration validation, source fingerprints and replacement history for portable definitions with explicit local bindings. `workspace-task-scope.ts` protects existing source/check references. The optional `team-store.ts` and `team-server.ts` own shared records and per-member credentials in a separate private directory; `team-ui.ts` renders their member interface. `team-share.ts` records one explicit local task publication and recovers its exact receipt without replay. This service never imports execution or reads developer checkouts. See [workspace reuse](workspace-reuse.md) and [team service](team-service.md) for inputs, roles and capacity limits.

`feedback.ts` captures local reports and sequence-checked updates with evidence references. `feedback-store.ts` reads bounded history and metadata without importing task execution. Feedback state is a recorded assertion, independent from claim verdicts; [feedback](feedback.md) documents its trust and recovery limits.

A workspace is the local coordination root selected by `--root`. It can contain
one or more sources, including sibling repositories or a directory of requirements.
It need not be a Git repository. Sources retain their own code, domain facts and
procedures; a workspace map links those owners instead of copying their documentation.
`workspace.ts` resolves sources and file references; `task.ts` owns task records and
continuity; `install.ts` owns optional Skill file installation and lifecycle.
`status.ts` composes read-only local diagnostics, isolating component failures without
inferring host discovery, automatic task selection or acceptance. Only an explicitly
selected task triggers continuity fingerprinting.
`delivery.ts` composes the selected agreement, continuity and explicit receipt assessment;
`delivery-view.ts` renders the same records as an offline HTML review. Neither executes
scenarios or observes a platform. Optional task scenarios bind declared consumer procedures
and obligation references; [delivery review](delivery-review.md) describes their limits.
`commands.ts` owns discoverable command help, `output.ts` presents one result as text
or JSON, and `resources.ts` locates packaged assets and copies examples into new
directories without executing them. None plans or schedules agents.

| Artifact                              | Owner and meaning                                                                           |
| ------------------------------------- | ------------------------------------------------------------------------------------------- |
| `.clinx/install/state.json`           | Local Skill placement, version, baseline hashes and ownership; not an attestation           |
| `.clinx/install/backups/UUID/`        | Original files and installation state retained before managed replacement/removal           |
| `clinx.config.json`                   | Workspace: explicit source roots/inputs, context routing, reviewed check definitions        |
| Existing maps and guides              | Maintained by their owners: source facts, navigation and operating procedures               |
| Optional workspace map or guide       | Cross-source navigation and coordination procedures; links to existing owners               |
| `clinx/tasks/ID/contract.json`        | Task: outcome, scope, invariants, decisions, authority; optional verification plan          |
| Contract `context` references         | Task: local design content included in the contract binding                                 |
| `checkpoints/NNNNNNNN.json`           | Immutable handoff note with input digests; legacy metadata remains readable; not completion |
| `revisions/*.json`                    | Previous JSON contract and revision reason/digests; no code rollback                        |
| `.clinx/runs/UUID/receipt.json`       | Local execution record; not signed or independently attested                                |
| Sibling stdout/stderr/XML             | Bounded private evidence artifacts retained for inspection                                  |
| `.clinx/evidence/ID/UUID/record.json` | Observer assertion and copied artifacts, bound at capture time; never a verdict             |

Delivery-record Zod definitions in `src/schema.ts` are the model source. `npm run build` generates
JSON Schemas. CLI validation adds cross-reference, uniqueness and filesystem checks;
JSON Schema shape validation alone is not equivalent. Markdown holds reasoning;
JSON holds machine records. The supported interfaces are the Skill, CLI, and JSON
schemas; the JavaScript modules are not a public SDK.

`clinx/` holds optional workspace guidance and task records; `.clinx/` holds
generated execution logs and captured attachments. Neither name implies public
content: protect private task records as well as logs. A **workspace** coordinates
delivery; a **source** supplies declared inputs. Neither has to be a Git repository.
`validate` checks structure and references; `verify` evaluates a selected claim
against its obligations. A **receipt** records one execution; an **attachment**
preserves an observation without certifying it. See the [CLI reference](cli.md).

Maps and guides have no mandatory location or filename. Add the
[workspace templates](../../templates/workspace) only for missing, useful knowledge;
source repositories do not require separate initialization or documentation scaffolds.
See [workspace ownership](workspace.md).

## Binding and recovery

Task digest hashes normalized task JSON plus the contents of explicit task context
files. A reference `{ "source": "service", "path": "docs/design.md" }` reads the file
inside the named source; omitting `source` selects the workspace root. References
cannot escape their root or traverse symlinks. Source fingerprints hash
declared local paths, contents and executable bits. Canonical JSON keys and source
paths sort by UTF-16 code units, independent of locale or Unicode collation rules.
Receipts capture before/after fingerprints; reconciliation checks current fingerprints
and artifact hashes. Checkpoints compare the task, relevant definitions and source bindings.
Input lists are explicit and have no default. Only project-declared exclusions apply;
an explicitly included path cannot itself be excluded. Previews expose these selectors.
No directory name or gitignore rule silently changes the scope. Context and task
record operations refresh project configuration instead of trusting a retained object.

Task `sources` selects the relevant source IDs; omitting it conservatively includes
all configured sources. Include dependencies and consumers, not only modified sources
or the check's working directory. All check and source-owned task context references
must belong to that scope. Revise the task when investigation changes the scope.

`definitionDigest` binds source selectors (including paths and exclusions) and operative
check definitions. Receipts bind only the selected claim's checks. Their `definition`
snapshot retains the relevant source selectors and selected checks together; its digest
and internal references can be checked independently of today's configuration. Damaged
definitions leave interpretation unknown, not a reconstructed pass. Valid historical
definitions still describe that run when current selectors or checks change.
Checkpoints and attachments bind all checks referenced by the task. Navigation, workspace
name and check descriptions do not participate. A config file explicitly included in
source `inputs` still binds its complete bytes; selectors are never silently rewritten.
Reconciliation interprets saved reports with the saved definition, compares current
bindings, and never promotes a stale historical pass. It does not merge receipts or
infer a check dependency graph. A task scope is reviewed input, not proof of completeness.
The receipt also binds its selected claim: changing `--claim` does not promote a
narrow run into broader acceptance, even when some checks overlap.

Tasks and raw runs are separate: a handoff can be useful without verified completion.
For repeated improvement, the external Goal/orchestrator owns budgets, authority and
continuation. Save hypotheses and observations in ordinary summary/next/blockers fields.
New checkpoints no longer accept structured loop metadata; old records remain readable.
The CLI stores user/agent assertions without owning their truth or running an agent.
Revision creates a new current contract and retains the old one. It does not delete
old receipts or force all work back to stage zero. Current reconciliation determines
whether a historical receipt still applies. No `mark-complete` or `force-pass` exists.

Revision validates the new contract against current checks and reads its references.
It validates the old contract's own structure, internal relations and task identity
without requiring obsolete checks or design paths to remain usable. History retains
the original JSON values in `previous`; `previousContractDigest` hashes that JSON
canonically, not old referenced files. `nextDigest` binds the replacement and its
current references. The CLI does not reconstruct a historical input binding from
today's bytes. Version referenced designs in their existing repository if their old
contents must be recoverable. Corrupt or misidentified contracts require explicit
repair; revision is not a force-overwrite path.

A successful contract rename is the revision commit point. If replacement fails,
cleanup removes this attempt's history only when the original contract remains
unchanged and the history inode and bytes still match. Changed records and uncertain
replacement outcomes (including I/O errors) retain history. Cleanup failures report the original failure and paths
for inspection. This handles caught failures, not crashes or power loss. The byte
comparison before rename is best effort, not atomic compare-and-swap: pause external
editors during revision. The lock coordinates only participating clinx writers.

`evidence.ts` retains optional reviewed observation attachments outside the verdict
path. Attachments require declared obligations; a continuity-only task must first
add a verification plan through `task revise`. It checks artifact integrity and local capture-time binding, not the target's
actual revision or remote freshness. Historical failures are not overwritten by new
passes. See [evidence](evidence.md) for size, privacy and interpretation limits.
Task context and selected status use its bounded metadata index for discovery;
this does not check artifact bytes, local applicability or remote state, and does
not participate in continuity or verdict decisions. Explicit inspection remains separate.

Writes use an exclusive workspace lock. Its unique identity is checked before release,
so an older process never removes a replacement lock at the same path. New files are
written and synced to a private same-directory temporary file, then published with an exclusive hard link; record
discovery does not select temporary names. Existing destinations are not replaced.
Writes enforce the same 8 MiB per-file bound as reads. This requires a filesystem
supporting hard links; there is no unsafe overwrite fallback or full power-loss guarantee.
Revisions replace only the explicitly named contract after preserving the previous JSON.
Skill installation preflights conflicts and records ownership. Updates/removal
preflight all managed paths, retain originals, and publish the installation record
last. Handled write failures attempt rollback without replacing concurrent edits.
User-owned files are not adopted, overwritten or deleted. Multi-file writes are not
crash-atomic; inspect the installation record and backups before recovery. Example
copying only creates a new directory and retains a failed partial copy for diagnosis.
See [installation lifecycle](installation.md).
The lock is not stolen automatically after a crash; see [CLI recovery](cli.md#recovery).

Task discovery isolates per-entry errors. A damaged newest checkpoint is reported,
not silently replaced with an older note; context requires reconciliation. A new
explicit checkpoint advances past its sequence and preserves the damaged file.
Record access is separate from source-root resolution: unavailable roots leave
current bindings unknown, while history remains readable. Retired source/check references
also keep structurally valid contracts, handoffs and historical observations readable;
revise the contract against current definitions before new work. `task list` and
`task show` do not require configuration. `evidence list` checks saved archives even
without valid configuration or a readable current contract, leaving local binding unknown.
Commands that need the current configuration or contract still reject invalid inputs. Operations that capture
new bindings or execute checks require available inputs. See [recovery](cli.md#recovery).

## Result adapters

`exit-code` records whether a command exited zero. It makes no assertion about tests.
`junit` parses bounded XML, rejects DTD/entity declarations, count inconsistencies
and duplicate testcase IDs, records failed/skipped cases, and checks expected IDs
and minimum passing count. It handles Surefire reports and Node's direct testcase
children under `testsuites`. It is a strict subset of the many JUnit dialects;
unsupported output is inconclusive, never silently passing. Nested `testsuite` and
`testsuites` containers are traversed; unknown structural children are rejected.
Receipts retain aggregate counts only. Detailed case identities remain in the saved
XML and are re-parsed on reconciliation, avoiding a second expanded testcase store.

File-based reports must be created or rewritten during the command according to
content/metadata observation. They are copied into the run directory. This guards
against accidentally reusing old reports, not a malicious script rewriting old XML.
Commands preserve argv strings, including empty and whitespace arguments, with a
nonblank executable and no NUL bytes. They use `shell: false`; a command that invokes a shell remains
arbitrary trusted code. Checks execute sequentially within a workspace to limit shared-report
interference, not to implement a distributed job scheduler. Executable resolution
preserves the selected invocation path, including symlinks and child-relative PATH
entries. It does not substitute a canonical target that might change tool behavior.

## Limits

- Execution support is macOS/Linux, Node 22.16+. Method and Skill are host-neutral.
- This is not a sandbox. PATH, environment, credentials and network are inherited.
  Side-effect declarations are review aids and opt-in guards, not enforced policies.
- Local receipts can be forged by a writer with filesystem access. There is no
  remote attestation, CI identity, signed evidence import or tamper-proof ledger.
- A relevant input omitted from `sources.inputs` or explicitly excluded is not covered.
  Declare meaningful code, locks and configuration. For broad scopes, explicitly
  exclude generated outputs and private records; otherwise they are read like other
  inputs. Installed dependencies and remote state are not automatically bound.
- Fingerprints are bounded: 8 MiB per file, 128 MiB per source, 50,000 entries including
  directories; symlink inputs are rejected. These are operational limits, not a full
  snapshot-isolation or hostile-filesystem guarantee. Narrow a large project honestly.
- Source mutation followed by restoration between fingerprint reads can evade detection.
  `current` means declared local bindings match, not remote or toolchain freshness.
  Product version and the CLI runtime recorded at execution are provenance metadata,
  not comparisons with the machine reading the record. `protocolVersion` identifies
  evidence interpretation rules; an unsupported protocol is unknown, never supported.
  Environment requirements need real project checks or platform evidence. No toolchain,
  container or remote environment is automatically locked or revalidated.
- Each stream is capped at 2 MiB. Truncated stdout JUnit is inconclusive. Logs can
  contain secrets; they are not automatically redacted. Do not publish `.clinx`.
- JUnit paths are literal, relative to check cwd; no glob discovery. All skips make
  the check inconclusive. Expected test identity should be set for consequential checks.
- A workspace lock does not coordinate another workspace writing the same sibling
  source, remote jobs, IDE edits or manual commands. Compare inputs and investigate drift.
- No browser automation implementation or enterprise endpoint is embedded. Use the
  host's tools and local guide; external obligations remain unresolved in CLI verdicts.
- Models are versioned and strict. Internal JavaScript modules are not a public SDK.
  During the current development preview, task format 1 supports an omitted verification
  plan and optional scenario declarations. Current readers accept older full-plan tasks;
  older readers may reject continuity-only or scenario-bearing tasks even though both
  say version 1. Use the reader shipped with
  the writer or a reviewed newer reader. Do not change a version number or invent
  claims to bypass validation. A stable release needs an explicit reader/writer
  compatibility policy before extending this format further.

## Implementation choices

TypeScript/Node provides the CLI runtime, JSON defines validated records, and Markdown
holds human and agent guidance. Execution uses existing project commands. The CLI
keeps a small set of result adapters; project tools retain ownership of other native
formats. New interfaces require a concrete use case, a stable boundary and behavioral
tests. See [contributing](../../CONTRIBUTING.md).

`feedback-handoff.ts` prepares a bounded, read-only continuation request for the original task. Its quoted records and command arguments do not dispatch an agent or grant authority.

`review-receipts.ts` discovers bounded matching-task receipt metadata without assessing applicability or running checks. Explicit selection reuses `delivery` and `reconcile`.

`review-agreement.ts` reads agreement/configuration digests and delegates opt-in form writes to `task.ts`; `review-agreement-ui.ts` owns the bounded basic requirement editor. Revisions preserve fields outside the form and use the existing history/rollback path. Configuration and agreement comparisons reject detected concurrent changes under the local lock; they do not isolate external filesystem writers.

`review-execution.ts` preserves durable operation identity before invoking `verify.ts`. Bound previews compare task/context, selected command definitions, resolved directories and declared inputs again under the writer lock. `review-execution-ui.ts` presents explicit execution, status and cancellation. `runner.ts` remains the only process executor; native failure and interruption semantics are retained. Request/result records correlate retries and unknown outcomes, not remote truth or acceptance.

`task-handoff.ts` assembles a bounded read-only continuation from current task/context and explicit project locations, comparing inspected bindings before returning. `review-continuation-ui.ts` presents it and rechecks before copying. Agent execution remains owned by the receiving host; no runtime or dispatch queue is added.

`workspace.ts` owns first-time source-map preview and exclusive creation with input comparison under the local lock. `review-workspace.ts` combines configuration state with existing static inspection; `review-workspace-ui.ts` presents the existing-project setup form. This creates missing coordination records, not project scaffolds or command readiness. Existing user configuration is never overwritten.

`review-plan.ts` validates conclusion/condition mappings against the inspected task and registered checks, then delegates digest-checked saves to the existing task revision owner. `review-plan-ui.ts` owns the preview-before-save editor and keeps external requirements distinct from executed evidence. A plan edit retains scenarios and rejects dangling references; it does not mutate check definitions or grant execution permission.

`workspace-checks.ts` owns reviewed check-definition changes, raw configuration digests and exact prior-text recovery records. `review-checks-ui.ts` provides the workspace-scoped registration/revision form under `--allow-check-writes`. Preview resolves locations without invoking commands. A prepared history record can survive interrupted publication and is not proof of a committed replacement; local writer locking and final comparisons do not isolate external writers.

`review-scenarios.ts` validates scenario-only replacements and existing condition references, then delegates digest-checked saves to task revision/history. `review-scenarios-ui.ts` owns collapsible ordered cards and preview of additions, changes, removals and mapping gaps. An empty list removes optional declarations without touching conditions or historical feedback. Platform labels and saved steps are not executed evidence.

`review-observations.ts` checks selected observation records and serves only declared archived bytes after record-digest and file-integrity checks. `review-observations-ui.ts` separates observer assertions, archive integrity, local binding and unchecked remote state; text previews use text nodes, downloads use attachment disposition and binary content type. These read-only routes reuse the bounded evidence index and never fall back to project originals.

`review-attachment.ts` compares form bindings and artifact previews before delegating capture to `evidence.ts`. That module shares one preparation path between read-only preview and locked capture, rereads input/byte bindings, reserves a new UUID directory exclusively and publishes metadata last. `review-attachment-ui.ts` uses an independent `--allow-attachments` capability, retains the UUID for uncertain-result inspection and holds further saves until explicit reload.

`review-overview.ts` derives navigation facts from the same `DeliverySnapshot` used for the detailed page. It retains selected-claim boundaries, index limits and distinct session capabilities without additional filesystem reads or verdict promotion. The task UI hides stale overview facts during refresh, restores task-scoped tabs and routes explicit actions to existing pages.

`host-continuation.ts` prepares native resume arguments and records explicit interactive terminal launches. Host execution, authentication, hooks, tools and permissions remain native. A local reservation prevents replay of the same operation ID; a missing result remains unknown. This adapter neither runs an agent loop nor infers session ownership, cross-client liveness or acceptance.
