# CLI reference and result semantics

[简体中文](../zh-CN/cli.md)

Use `clinx open` to start the main product. It opens the system browser in an interactive terminal; `--no-browser`, `--json` and headless output suppress automatic opening. The printed private URL remains usable if the browser launcher fails. `open` shares the existing `workbench` editing and recovery profile, keeps project checks disabled unless `--allow-checks` is supplied, and allows team creation before code configuration. `workbench` remains compatible; `review` defaults to read-only. See [the short product start](cold-start.md#open-clinx).

Team-to-local connection, association, publication, adoption and recovery commands
are described in [the team workflow](team-workflow.md#use-from-the-local-host-or-cli).

This page defines command inputs, outputs, limits, and recovery behavior. For a guided
workflow, use the [CLI walkthrough](walkthrough.md). For installation and Skill-file
management, use the [installation guide](installation.md).

`clinx --help` lists commands;
`clinx task add --help` (or `clinx help task add`) explains that command and its inputs.
Output is readable text by default, consistently in terminals and pipes. Use `--json`
for machine results, including structured help and version. Errors go to stderr with
`error`, `code` and `hint` in JSON mode; schema errors also include field-level `issues`.
Unknown/misapplied options and explicitly blank option values are errors; omit an
optional value to use its default. clinx itself does not prompt, emit ANSI colors or collect telemetry.
Explicit `task continue --run` hands the terminal to the native host, whose interactive output
and settings remain its own; this operation rejects `--json`.
`--root` selects an existing directory (default: invoking cwd); no parent discovery.

`workspace export`, `workspace preview --file PATH` and `workspace apply --file PATH` reuse a reviewed engineering definition with explicit local bindings; see [workspace reuse](workspace-reuse.md). The optional `team init`, `team member-add`, `team member-list`, `team member-rotate`, `team member-revoke` and `team serve` commands administer a separate private collaboration directory. `team share ID --file PATH [--apply --digest HASH]` and `team share-status ID --file PATH` operate from the local task workspace. `team updates ID --file PATH [--limit N --after CURSOR]` reads shared requirement changes and member events along that original binding; it does not modify local tasks or execute decisions. See [team service](team-service.md). The directory owner can use `team backup --to PATH`, `team backup-verify`, and `team backup-restore --to PATH --apply --digest HASH` for bounded UUID-namespaced team recovery. Team initialization can create its explicitly selected new directory. Share outcomes use exit 0 for confirmed, 1 for rejected, 2 for unknown and 3 for input/identity failure.

For a shared PostgreSQL authority, use `team database-init` or `team database-attach` with the exact workspace identity and an explicit database URL. `team backup-restore --postgres` restores a verified backup into a fresh database workspace. See the database section of [team service](team-service.md); no existing file team is migrated implicitly.

| Command                                                                                                                                                                                                           | Effect                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `resources`                                                                                                                                                                                                       | Locate installed Skills, templates, schemas, guides and examples; no writes                |
| `status [ID]`                                                                                                                                                                                                     | Summarize local setup and tasks; assess continuity only for an explicit task; no execution |
| `delivery ID [--receipt PATH --claim NAME] [--to NEW.html]`                                                                                                                                                       | Review selected task evidence, scenarios and handoff; optionally export offline HTML       |
| `workbench [--locale en\|zh-CN --port N --allow-checks --allow-host-setup --with-codex --codex-socket PATH]`                                                                                                      | Open the editable local workspace; checks and native access remain explicit choices        |
| `review [ID] [--receipt PATH] [--allow-feedback] [--allow-team-writes] [--allow-task-writes] [--allow-checks] [--allow-workspace-setup] [--allow-source-relocation] [--allow-check-writes] [--allow-attachments]` | Local-only browser review with optional sequence-checked feedback writes                   |
| `example list`                                                                                                                                                                                                    | List public practice cases and required tools                                              |
| `example copy NAME --to DIRECTORY`                                                                                                                                                                                | Copy into a new directory, without executing or installing anything                        |
| `inspect`                                                                                                                                                                                                         | Read bounded local manifest/docs candidates, without initialization, writes or execution   |
| `init [--agent generic\|codex]`                                                                                                                                                                                   | Preview additions, no writes                                                               |
| `init ... --apply`                                                                                                                                                                                                | Install both Skills/licenses and entry; record file ownership; conflicts stop writes       |
| `skill status`                                                                                                                                                                                                    | Compare recorded, current and bundled Skill files; no registry or host query               |
| `skill update [--apply]`                                                                                                                                                                                          | Preview/update managed files, preserving user files and backing up replacements            |
| `skill remove [--apply]`                                                                                                                                                                                          | Preview/remove unchanged managed files with backups; leave task data and unmanaged files   |
| `task add --file PATH`                                                                                                                                                                                            | Validate explicit JSON contract, exclusive-create task                                     |
| `task list [--limit N --after NAME]`                                                                                                                                                                              | Page through compact task summaries; no automatic task selection                           |
| `task show ID [--limit N --after NAME]`                                                                                                                                                                           | Read the saved contract, latest handoff and a page of revisions without configuration      |
| `task revise ID --file PATH --reason TEXT`                                                                                                                                                                        | Preserve previous contract and apply this explicit replacement                             |
| `task revision-recover ID [--apply --digest HASH]`                                                                                                                                                                | Inspect or close an interrupted agreement revision without replay                          |
| `task revision-receipt ID --record REVISION`                                                                                                                                                                      | Read one original local revision observation                                               |
| `task checkpoint ID --file PATH`                                                                                                                                                                                  | Append a validated, input-bound continuity note                                            |
| `evidence attach ID --file PATH`                                                                                                                                                                                  | Copy reviewed observation artifacts; does not approve any claim                            |
| `evidence list ID [--record UUID]`                                                                                                                                                                                | Check attachment bytes/local binding; no remote observation                                |
| `context ID [--focus discover\|contract\|build\|verify\|learn]`                                                                                                                                                   | Return contract, latest handoff, drift and relevant reference index                        |
| `validate [ID]`                                                                                                                                                                                                   | Validate config/source roots and optional task/reference binding; no project commands      |
| `verify ID [--claim NAME]`                                                                                                                                                                                        | Preview exactly the selected commands and external obligations                             |
| `verify ID --run [--allow-external] [--work UUID] [--candidate JSON]`                                                                                                                                             | Execute selected reviewed checks and write a local receipt                                 |
| `reconcile ID --receipt PATH [--claim NAME]`                                                                                                                                                                      | Reconcile existing evidence against current declared inputs; no execution                  |

`--file` paths are relative to the invoking shell's cwd, not `--root`, because they
are explicit import inputs and may live outside the project. `--file -` reads one
complete piped JSON document, limited to 8 MiB; an interactive terminal is rejected.
`--to` is also relative to invoking cwd and its parent must already exist. Receipt paths are
resolved within `--root`. Source roots may be absolute or relative to `--root`,
including explicit sibling paths. Check cwd is confined to its source; report paths are confined to
that cwd. No template expansion or shell interpolation is performed.
Configured check argv values preserve empty strings and whitespace exactly; the executable must
be nonblank. Commands allow 1–128 strings, each at most 16,384 characters and without NUL.
Check IDs must be unique ignoring case, because they name artifacts on both
case-sensitive and case-insensitive filesystems. This is validated before execution.

Bootstrap diagnostics expose an allowlisted `causeCode` without paths or stacks.
`EMFILE`/`ENFILE` report `RESOURCE_LIMIT`; unavailable package modules retain
`INSTALLATION_INCOMPLETE`. Unexpected command failures use `CLI_FAILED`, not an
installation diagnosis. The CLI does not promise startup at a particular OS open-file
limit; bounded application traversal is tested separately from the runtime loader.

`metrics [ID] [--locale en|zh-CN]` reports existing local activity metadata and optional usage events. No UI events are collected automatically. Missing durations remain unknown; the report does not claim productivity or acceptance. See [local activity observations](metrics.md).

The optional local SQLite ledger is configured with `activity configure --file PATH`, and records selected existing archives through `activity capture --file PATH`. Both are previews until explicitly applied with the returned digest. `activity status [TASK]` reads retained observations; it does not connect to a host or upload to a team.

## Resource discovery and local Skill lifecycle

The native-agent CLI and Workbench use the same resource catalog, snapshots and installer. The plural `resources` command still locates assets bundled with the CLI; singular `resource` operates on the selected workspace's catalog.

| Command                                                                                                | Effect                                                                                                                 |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `resource search [TEXT] [--connection ID --type TYPE --project ID --tag TAG --limit N --after CURSOR]` | Read-only bounded metadata and saved-content search; no attachment payloads                                            |
| `resource show ID [--connection ID]`                                                                   | Read one current revision and digest; JSON includes exact saved bytes                                                  |
| `resource capture --file PATH --apply`                                                                 | Save the exact reviewed resource under the supplied snapshot ID                                                        |
| `resource adopt --file PATH [--apply --digest HASH]`                                                   | Preview or apply the selected task-material adoption or exclusion; reject with explicit apply                          |
| `resource decision ID`                                                                                 | Read the original decision receipt, not a replacement write                                                            |
| `resource project --file PATH [--apply --digest HASH]`                                                 | Preview or apply the exact active Skill to the local workspace                                                         |
| `skill managed`                                                                                        | Inspect real managed file state and pending operations                                                                 |
| `skill manage NAME --action remove\|rollback\|finalize [--apply --digest HASH]`                        | Preview or explicitly remove/recover a managed Skill                                                                   |
| `resource snapshot ID --digest HASH [--task ID --attachment PATH]`                                     | Read a fixed saved version or one exact auxiliary file offline; optional task binding enforces context exclusions      |
| `skill discover NAME --codex-socket PATH`                                                              | Observe actual native Skill discovery for the verified local entry; no model turn                                      |
| `resource import-git --file PATH [--apply --digest HASH]`                                              | Preview or save a complete Skill from a fixed local Git commit; refresh only an explicitly selected existing Git Skill |
| `resource catalog-migrate [--apply --digest HASH]`                                                     | Preview or activate the complete local catalog's SQLite authority                                                      |
| `resource request ID`                                                                                  | Inspect the original local catalog mutation receipt                                                                    |
| `resource collection --file PATH`                                                                      | Read exact collection membership and resolve current available versions                                                |
| `resource collection-use --file PATH [--apply --digest HASH]`                                          | Preview or adopt an explicit subset into one task revision                                                             |
| `resource collection-status ID`                                                                        | Inspect the original batch adoption receipt or unconfirmed operation                                                   |
| `resource reviews TASK`                                                                                | Read private, explicitly reported resource retrospectives                                                              |
| `resource review-evidence TASK`                                                                        | Select exact local receipt metadata; not usage or causal evidence                                                      |
| `resource review-show ID --task TASK`                                                                  | Inspect the original retrospective receipt                                                                             |
| `resource review --file PATH [--apply --digest HASH]`                                                  | Preview or save a private fixed-version retrospective                                                                  |
| `resource improve --file PATH [--apply --digest HASH]`                                                 | Review and explicitly publish a replacement local resource body                                                        |
| `resource contribute --file PATH [--apply --digest HASH]`                                              | Review and explicitly submit a team resource improvement proposal                                                      |
| `resource contribution-status ID`                                                                      | Inspect the original proposal and team decision without submitting                                                     |
| `resource observation ID --task TASK`                                                                  | Read optional native Skill entry-read classification metadata                                                          |
| `resource observation-remove ID --task TASK --apply --digest HASH`                                     | Delete the exact optional local observation only                                                                       |

See [team workflow](team-workflow.md) and each command's `--help` for exact inputs. All write previews are read-only; capturing a snapshot and recording a rejection require explicit apply. Preserve the original input and reviewed digest. Reread the original decision or local Skill manager after an unknown response. No command infers host discovery, starts a model or grants tool access.

### Transactional local catalog storage

This optional migration covers the local project and resource catalog, including immutable history and original pending requests. It does not migrate task agreements, native execution archives, resource adoption records or team data. Existing workspaces stay on their file catalog until explicitly migrated. Use an installed Node.js 22.16+ with the built-in SQLite module. The module is experimental in Node 22 and may emit a runtime warning.

Stop all other clinx processes for the workspace, including older Workbench versions, and back up the entire private catalog before applying. Older binaries do not recognize the migration fence and must not be used against a migrated workspace.

```sh
clinx resource catalog-migrate --json
clinx resource catalog-migrate --apply --digest REVIEWED_DIGEST --json
```

The read-only preview checks the complete original index and transaction chains (up to 4,096 receipts and 128 MiB of original bytes), counts committed and reserved requests, and binds the exact source and workspace to a digest. Apply checks it again, imports and reads back the original bytes, then persists the migration intent and activates the staged SQLite directory. Original JSON remains unchanged as a historical archive. Once active, all updated clients read and write SQLite only; a new catalog request and its index update commit in one native transaction. No dual writes or automatic fallback occur.

If activation was interrupted, the same command with the original digest verifies the exact stage and finishes activation. If SQLite needs rollback-journal recovery after a crash, stop the other writers. If a stale workspace write lock remains, inspect its owner and remove only that lock after confirming its writer has exited. Then explicitly reapply the recorded migration digest. This does not restore old JSON or replay requests. An absent, conflicting or damaged marker/database needs inspection and a consistent backup; never delete the migration marker to force a fallback. Back up the marker and SQLite directory together with the rest of the private workspace while writers are stopped. This is a single-machine local store, not distributed team storage or protection against arbitrary edits by the filesystem owner.

## Workspace and task scope

`task handoff` and `task continue` accept optional `--verification JSON` with exactly `receipt`, `claim` and `digest`. The result page generates this selection; the receipt must be a `.clinx/runs/<run-id>/receipt.json` for the current task and its digest must match the reviewed bytes. The selected context includes recorded failure/log references and a fresh reconciliation. It grants no execution authority; changed records require returning to results.

`clinx workbench` is the interactive editing entrypoint. On macOS/Linux its AI connection page can explicitly start the installed Codex in place, preserving task context; default startup and navigation launch nothing. Read-only `review` does not enable this action. It starts with project setup when needed, then requirement intake and the existing delivery workflow. `--allow-checks` enables reviewed project execution; `--allow-host-setup` enables reviewed visual connection to an existing local host; `--codex-socket PATH` enables explicit actions on an existing private native endpoint. Alternatively, `--with-codex` starts the installed Codex CLI with an owned private connection on macOS/Linux; it cannot be combined with `--codex-socket`. It starts no session or turn, keeps native permissions, and stops its owned process when the workbench closes. The adapter remains experimental. See [local workbench](local-review.md).

`clinx review [ID]` starts a local review; omit ID to browse workspace tasks, with opt-in feedback on their pages; see [local review](local-review.md) for access, retry and shutdown behavior.

Feedback commands `feedback add ID --file PATH`, `feedback update ID --record NAME --file PATH` and `feedback list ID [--record NAME]` retain the problem and repair history on the same task. See [feedback](feedback.md) for input schemas, retry/concurrency behavior, evidence requirements and bounded discovery. `feedback handoff ID --record NAME [--locale en|zh-CN]` prepares a read-only continuation request (Markdown by default; metadata plus `markdown` in JSON). These commands never dispatch an agent or change claim verdicts.

`delivery ID [--receipt PATH --claim NAME] [--to NEW.html --locale en|zh-CN]` returns a selected-task review without execution. Its exit zero means the view was returned; inspect the selected verdict and gaps. Only `--to` writes a new file. See [delivery review](delivery-review.md) for output semantics, safe export and optional task `scenarios`.

`resources --json` returns `skills.delivery` and `skills.knowledge` paths. Initialization
and managed updates/removal cover both Skills; either complete folder is independently usable.

init does not write a configuration, map, guide or task. Use the Skill directly,
or prepare a reviewed configuration when records are useful; optional
[workspace templates](../../templates/workspace) remain available. Existing project files
are not replaced by initialization. Skill updates replace only reviewed managed
files against their recorded baseline. [Installation and recovery](installation.md)
describes ownership, conflicts and backups. A missing config error is not a reason
to block normal engineering.

Every source requires a nonempty `inputs` list of literal paths. `exclude` removes
declared subtrees; explicitly naming an input that is itself excluded is an error.
There are no implicit directory-name or gitignore exclusions. `verify` previews the
source selectors alongside checks. Declare meaningful locks/configuration and exclude
generated/private records when using broad scopes. Symlink inputs are rejected;
executable symlinks preserve their invocation identity and are not source inputs
merely because a command uses them. Scope validation does not infer omitted inputs.
Each source is bounded to 50,000 entries (including directories), 128 MiB total,
and 8 MiB per file.

`--root` selects a workspace coordination directory, not necessarily a Git repository.
Task `sources` is an optional nonempty list of relevant source IDs; omitting it binds
all configured sources. Include unchanged dependencies and affected consumers. Check
sources and source-owned task references must be inside the task scope. `validate ID`
checks those roots; `validate` without an ID checks every configured root.

Tasks select source IDs, not per-task `inputs` overrides. All tasks selecting one source
share its configured selectors: a change elsewhere inside a broad `src` input can require
reconciliation even when the task's behavior is unaffected. Two source IDs cannot alias
the same real root. This conservative binding does not identify semantic impact; inspect
the change before deciding what to recheck. Narrow inputs only after accounting for shared
dependencies and consumers, never merely to restore a matching digest. Selector edits also
change bindings; omitted dependencies can change behavior while declared inputs still match.

Both config and task `context` accept `{ "source": "service", "path": "docs/design.md" }`.
Omit `source` for a workspace-local file. Task reference bytes bind the agreement;
config context is navigation. Paths stay inside the selected root, without symlinks.
`context ID` filters navigation by focus and, for source-owned entries, by task source
scope. Workspace entries remain eligible. This is relevance selection, not permission.
An explicit `--focus` wins. Otherwise `context` and task handoff preparation use the latest
readable checkpoint's focus; without one they use the task mode: design → contract,
implementation → build, review → verify, diagnosis → discover. A damaged checkpoint stays
reported and never falls back to an older one. Use `--focus discover` to request investigation
regardless of the default. This selects references; it does not revise the task or authorize work.
Workspace-local references are relative to `--root`, not the task's directory.
See [workspace layout](workspace.md) for document ownership and input/output separation.

`definitionDigest` binds task source selectors and selected check execution definitions.
Receipt `definition` saves both source selectors and selected checks; its digest and
internal references are verified independently of current configuration before
interpreting historical observations. Damaged saved definitions leave interpretation
unknown. Navigation-only
changes, unrelated checks/sources, product version and the reader's runtime do not
invalidate a scoped receipt. A config file explicitly listed in source inputs still
binds its whole content. Checkpoints and attachments bind all task-referenced checks.
Record format and evidence `protocolVersion` are separate from product version;
an unsupported protocol yields unknown applicability. `current` describes declared
local bindings, not all toolchains or remote state. Verify environment requirements
with actual project checks or platform evidence, not with the reader's environment.
Use `reuse: "run-only"` on checks that observe mutable runtime state, such as live
service responses or deployment status. The immediate execution verdict reports
what was observed during that run. Reconciliation retains the observed pass or
failure but marks the runtime evidence historical; the affected current obligation
is unresolved until checked again. Source-bound checks remain independently
assessable. The default `source-bound` is appropriate only when the declared
inputs are sufficient for reuse. Reading a receipt never re-executes a command.
For a run-only receipt, `runtimeEvidence.inputApplicability` separately reports local
binding and artifact applicability, and `observedDecision` evaluates the recorded run
against those inputs. This is diagnostic context, not renewed runtime support; the
ordinary current verdict retains its original meaning.

Changes to a relevant binding can stale the whole receipt. `reconcile` does not merge
receipts or infer check dependencies. Preserve unaffected code, but use a new run of
the selected claim for current CLI support;
see [binding and recovery](architecture.md#binding-and-recovery).

An empty repository can use the Skill immediately. CLI fingerprints need real files;
retain an actual requirement/design if records are already useful, then declare code
as it appears. Otherwise use an ordinary handoff until there are meaningful inputs.
Do not create dummy files, invent a check or include generated receipts to satisfy a schema.

## Local status without initialization

`clinx status` combines CLI version, managed Skill state, optional configuration and
one page of task summaries. It does not fingerprint source contents or select a task by recency.
`clinx status ID` reads only that task and compares its saved input binding; unrelated
task histories are not read. Pagination options apply only when no ID is supplied.
Missing or broken components are reported independently where possible. Exit zero
means a snapshot was returned: inspect `issues` and each task's issues, not just the
exit code. A valid configuration does not establish source accessibility or readiness.
Configuration schema diagnostics retain field paths and reasons in `issues[].fields`,
in both JSON and text output, without echoing the input document.
Text output identifies missing or modified Skill files and package differences.
Task summaries show the saved handoff state; selecting a task also shows its summary
and blockers. These are historical notes to recheck, not current approvals or proof
that a blocker still exists.

No setup, installation, project command, approval check or remote query runs. A Skill
not managed here may already be available through the host or team; `hostDiscovery`
remains `not-observed`. `acceptance` remains `not-assessed`, even when saved inputs match.
Use this for troubleshooting or resumption, not as a ritual before every task.

## Static inspection before onboarding

Without configuration, static inspection examines the selected root and bounded
Git checkout candidates below it. A regular `.git` file or directory is a marker,
not a verified branch, remote or permission. For a non-checkout coordination
directory, one additional grouping level is considered. At most 16 checkout
candidates, 256 directory entries and 32 directory hints are considered. Hidden
and common generated directories are omitted; links and parent directories are
not traversed. `locationsTruncated` reports bounded enumeration and
`discoveryIssues` reports discovery problems. Candidates have an origin, and
discovered candidates also identify their local location and marker type. They
are not connected sources and do not determine evidence scope.

`clinx inspect --root /path/to/project` works without a clinx configuration.
With valid configuration it reads explicitly declared sources by default. When the
coordination workspace is not among the inspected sources, `coordination` retains
only direct guidance/catalog and possible Skill directory locations, respecting
configured exclusions. These are path hints without hashes or command discovery;
the coordination workspace is not added to the sources. The product settings show
these entries and source entrypoints even when no command candidates exist.
The product's project settings can explicitly discover additional local checkout
candidates without changing the configuration. Recognized Xcode bundles have
separate metadata discovery described below. It returns document/manifest paths and hashes,
possible Skill directory locations (`skillDirectories` per source), command candidates,
their origins, review notes and parse/access diagnostics. Inspection and task handoff
share direct guidance locations, including `AGENTS.group.md` and `docs/README.md`,
and recognize the standard `.claude-plugin/marketplace.json` and
`.cursor-plugin/marketplace.json` catalog entrypoints by path and bounded digest.
Catalog contents are not interpreted. Skill directories are not enumerated;
these hints do not establish native host discovery,
effective policy or authorization. When no commands are found, follow applicable
project guidance or the existing host's approved capability catalog; do not infer
that the project has no tools or invent a replacement. Inspection does not
read `.env` files, run commands, scan the parent workspace, expand monorepo globs,
probe a network service, install tools or write configuration.

Supported candidates include package scripts (npm/pnpm/yarn/bun command
conventions), Maven compile/test/verify (preferring a present `mvnw`), Python tool
entrypoints, and declared clinx checks. Package manager declarations or a single
lockfile family are used; without either, npm is explicitly labeled a convention.
Conflicting/unsupported manager evidence does not produce a guessed script command.
For nested projects use an explicit `--root` or configured sources.

Python discovery recognizes actual pytest, Ruff and Pyright declarations in
`pyproject.toml`, and named standalone configurations (`pytest.toml`, `pytest.ini`
and their dot-prefixed variants, `ruff.toml`, `.ruff.toml`, `pyrightconfig.json`).
It parses bounded TOML data without executing project code; it does not expand
Python workspace members or infer pytest from a directory or a comment. A single
recognized lockfile family or an explicit uv table is an environment-manager hint:
uv candidates use `uv run --no-sync`; Poetry, PDM and Pipenv use their `run`
convention. Without such a hint, use the project's selected interpreter/environment
(`python -m pytest`, `ruff check .`, or `pyright` are conventions). Conflicting
manager evidence or an unreadable higher-priority configuration is reported rather
than silently switching to another toolchain. Tool versions, configuration
compatibility, environment availability and test selection still require review.

Other common project-owned entrypoints (such as Makefile, Taskfile, Dockerfile,
Compose, Go, Cargo, Mix, Python requirements and contribution guides) are indexed
by path and bounded file digest for manual investigation, without guessing their
commands. The workbench shows relevant build/start/test/check candidates before
and after connection; these are navigation only, not executable approvals.

Gradle discovery hashes root `settings.gradle`, `settings.gradle.kts`, `build.gradle`
and `build.gradle.kts` without evaluating them. It offers `./gradlew tasks --all`
when a regular wrapper exists, otherwise the explicitly labeled `gradle tasks --all`
convention. An unsafe wrapper is a gap and does not trigger a global-tool fallback.
These are inventory candidates, not test/build checks or proof of Android usage.
Even listing Gradle tasks may execute configuration/plugins or start daemons.

Xcode discovery visits at most 256 immediate root entries and 16 recognized bundle
entries. It hashes only `.xcodeproj/project.pbxproj` or
`.xcworkspace/contents.xcworkspacedata`, without parsing schemes or expanding workspace
members. It offers literal-argument `xcodebuild -list -project ./NAME.xcodeproj` or
`xcodebuild -list -workspace ./NAME.xcworkspace`. Missing, linked, oversized or unsafe
metadata and truncation appear as diagnostics. Inventory does not establish Xcode,
SDK/JDK, signing, destination or device readiness; executing native tools later may
resolve dependencies or write state. No test task, variant, scheme or destination is guessed.

Manifest/script names are untrusted data. Bodies are not printed, and scripts are
not imported or executed. Every candidate has `readiness: not-checked` and
`sideEffects: unreviewed`; even a test script can invoke hooks or remote writes.
Read the actual definition, invoked files and target before using it. An executable
wrapper's presence does not prove permission, tool availability or runtime health.
Inspection reads are capped at 256 KiB per document/manifest and 256 scripts per
manifest; symlinks are rejected. Missing optional files are normal; unreadable or
unsupported ones appear as diagnostics. An unavailable or unsafe declared check
directory is reported without discarding other candidates. Invalid clinx configuration
or an unavailable source root is a command error.
Exit 0 means inspection completed (possibly with diagnostics), not project validity.

## Models

[Config schema](../../schemas/config.schema.json), [task schema](../../schemas/task.schema.json),
[checkpoint input](../../schemas/checkpoint-input.schema.json), [checkpoint record](../../schemas/checkpoint.schema.json),
[receipt schema](../../schemas/receipt.schema.json), [evidence input](../../schemas/evidence-input.schema.json)
and [evidence record](../../schemas/evidence.schema.json) are generated from runtime models.
Use the CLI to also validate cross-references and path constraints.

A continuity-only task omits `defaultClaim`, `claims` and `obligations` together.
It can use `task add`, `task revise`, `task checkpoint` and `context` with reviewed
source inputs, without inventing acceptance claims. Verification requires all three
fields as a complete plan; a partial or empty plan is rejected. Add it through
`task revise` when needed; the changed binding requires reconciliation of old notes.
Existing contracts with claims retain their shape and binding semantics.

Claims are explicit task labels, not built-in quality levels. Each claim has at
least one obligation; each obligation references one or more existing checks (all
required) or an unresolved external condition. The same check can support multiple
obligations only when its assertions actually cover them; a human/agent reviews
that semantic mapping. `defaultClaim` must name a declared claim.

Result formats:

The method does not require JUnit or any test framework. Use the project's native
tools. The CLI currently interprets only exit status and a strict subset of JUnit XML;
language-neutral execution is not universal report-format support.

```json
{ "format": "exit-code" }
```

Use this for a reviewed command whose exit status expresses the intended assertion,
such as a compiler, schema validator or native test command. It preserves stdout/stderr
but does not parse test counts, skipped cases or native JSON/TAP/device reports.
Confirm the actual selection and failure semantics with the native tool; an accepted
job, zero tests or successful report export may still exit zero. If a repeated gap
needs automation, add a focused project-owned assertion, not a mandatory new framework.

JUnit XML is an optional report adapter, not a Java requirement. Use it when the
existing tool emits a supported report and structured test identities are useful:

```json
{
  "format": "junit",
  "from": "files",
  "paths": ["target/surefire-reports/TEST-example.PolicyTest.xml"],
  "minTests": 1,
  "expectedTests": ["example.PolicyTest#rejectsUnavailable"]
}
```

`from: "stdout"` requires XML-only stdout and no paths. Default `minTests` is 1;
`expectedTests` defaults empty, so configure it when test selection matters. IDs use
`classname#name`, with the suite name as fallback when classname is absent. Failed
tests fail a check, skips or missing expected identities make it inconclusive.
Malformed, absent or unchanged old reports never pass. DTDs/entities, duplicate
identities, inconsistent counts and unsupported suite-level failures/skips cannot pass.
Completed nonzero commands still archive fresh JUnit reports and record counts when the
whole report set can be interpreted. Even all-passing reports do not override process
failure. Invalid, absent, stale or unarchivable reports leave counts unavailable; later
fresh files are retained for diagnosis. The reason preserves both the process failure
and report issue. Interrupted, timed-out or unknown runs do not gain test counts.
A nonzero command fails;
failure to start, timeout, interruption or unknown execution is inconclusive. Each check has a default
120-second timeout (configurable 50 ms–1 hour).

Node can emit a passing file-level entry when a name filter selects no named tests.
The adapter conservatively recognizes `classname="test"` entries whose name matches
or is a path suffix of their `file` attribute (normalizing slash direction and a leading
`./`). Such entries preserve reported counts but require their exact IDs in
`expectedTests`; otherwise assessment is inconclusive. First fix the intended named-test
selection. Explicit file IDs are appropriate only when reviewed file assertions are
intentional. This convention is not general zero-test detection and does not establish
what ran inside a file. Other producers still require reviewed selection semantics.
Reconciliation applies this check to saved reports too, regardless of an old pass field.

The supported subset traverses nested `testsuite`/`testsuites`, including Node's
direct testcase children. Unknown structural children (including unsupported rerun
extensions) are inconclusive, not ignored. `properties`/`property` and text-only
`system-out`/`system-err` metadata are supported. Reports stay in their saved native
XML; receipt `summary` contains only `total`, `passed`, `failed` and `skipped`.
Reconciliation re-parses the full saved reports, not just the counts.

For browser/device/trace evidence, keep the native artifact with its existing owner
and inspect it using the host's tools. Optional [attachments](evidence.md) can retain
reviewed regular-file exports within their size limits; they cannot directly import
a directory result bundle or promote it to acceptance. A missing parser does not
block normal engineering, and converting prose into passing JUnit is not verification.

## Exit status and claims

| Exit | Meaning                                                                                  |
| ---- | ---------------------------------------------------------------------------------------- |
| 0    | Valid structure / successful local mutation / preview; for verification, supported claim |
| 1    | At least one applicable required observation failed                                      |
| 2    | Unresolved obligation, missing evidence or stale applicability                           |
| 3    | Invalid input, unsafe path, storage/lock problem or other operational error              |

Always read the response: a preview's exit 0 is not a claim verdict. Fresh passing
checks support only declared obligations. External obligations remain unresolved;
the CLI has no manual acceptance override or signed external receipt importer.
Optional [evidence attachments](evidence.md) archive external observations separately.
Listing exit 0 does not assert intact bytes, current remote truth or acceptance;
inspect each entry and its limitations. Attachments never change verify.

## Recovery

Verification and reconciliation include `verdict.checks`: each required check's
execution state, recomputed observation, reason and artifact paths relative to the
workspace root. Use these to locate a missing executable, bad test selection, failure,
timeout or unreadable report without guessing from an aggregate verdict. A missing
execution appears as `not-recorded`, not success. Saved local observations may still
show pass when `applicability` is stale: they cannot satisfy current obligations.
Always interpret observations together with applicability and the claim decision.

Raw logs and receipts are in `.clinx/runs/UUID/`; nothing is uploaded. Inspect the
receipt's check reason, execution state and bounded stdout/stderr before retrying.
Failure to save evidence preserves known execution facts and available artifacts,
but leaves the observation inconclusive. Unexpected execution errors are `unknown`,
not proof that nothing ran. Inspect possible effects before retrying any write.
If a run could not finish writing a receipt, its partial logs are not a verified
result. SIGINT/SIGTERM cancels the current child process group; SIGKILL or an OS
crash cannot guarantee cleanup or a finalized receipt.

New files publish complete bytes under an exclusive final name. A crash may leave
an unselected `.clinx-write-UUID.tmp`; do not rename it into a receipt or infer success
from it. Preserve uncertain results for diagnosis. Every written file is limited to
8 MiB, matching reads; multi-file runs are not transactions.

The exclusive `.clinx/write.lock` contains a PID, creation time and unique nonce.
Before releasing it, clinx checks the file identity and bytes; if another process or
user replaced that path, the current lock is retained and the operation reports cleanup
as incomplete. If a writer crashed, confirm the recorded process is gone and no writer
remains before removing only that lock manually. PID existence alone does not prove
identity. clinx never steals the lock automatically. Two distinct workspace roots are
not a shared lock domain.

`context` reports `no-checkpoint`, `inputs-match` or `reconcile-required`. It does
not replay commands, choose a task or detect remote state/liveness. For revision,
prepare the complete next contract and pass a reason. Removed old checks or moved
old design paths do not block a valid replacement. The new contract must reference
current checks and readable, bounded files; old contract corruption or an ID mismatch
still blocks replacement. Previous JSON is retained, not historical referenced bytes;
see [revision binding](architecture.md#binding-and-recovery). No code rollback occurs.
Task IDs match `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$` and identify
`clinx/tasks/<id>/contract.json`. Titles can use the user's language and are not unique
keys. `task add` refuses an existing contract; `task revise` cannot change its ID.
Even a title-only revision changes the task digest, so earlier matching handoff/evidence
bindings differ. See [task naming](workspace.md#name-a-task-for-retrieval-and-continuity)
for the recommended style and portability limits; existing valid IDs need no migration.

### Interrupted agreement revisions

The portable `clinx/tasks/<id>/contract.json` is the sole current agreement. Before a participating writer publishes its revision archive and replaces the agreement, it durably records the original byte digests under `.clinx/task-revisions/<id>/`. The archive is persisted before the atomic contract replacement. The final receipt distinguishes an observed replacement, original, identical bytes, changed agreement or missing agreement; it is a historical observation, not a proof of execution or acceptance.

If a process dies during revision, the active intent fences further agreement writes (including new authorization and missing-contract recovery). After confirming any stale workspace lock owner has exited, inspect the original transaction and explicitly close the exact reviewed observation:

```sh
clinx task revision-recover feature --json
clinx task revision-recover feature --apply --digest REVIEWED_DIGEST --json
clinx task revision-receipt feature --record REVISION --json
```

Closing an interrupted transaction never replaces the contract, applies the proposed agreement, or replays an authorization. It preserves the historical archive and any remaining staging files. The preview identifies the staging paths and observed digests so they can be inspected locally; a mismatched revision archive cannot be sealed as a valid outcome. If the response is lost, read the exact original receipt before taking another action. Existing historical revisions are not rewritten to invent receipts. A changed or missing agreement may need a separate explicit revision or requirement recovery. These guarantees apply to updated participating clients and a local filesystem supporting atomic publication and directory synchronization, not to arbitrary external edits, older clients or distributed writers.

`task list` returns `{tasks, nextAfter}` with titles, modes, checkpoint sequence/time,
focus/state and record issues, not full handoff text or current check applicability;
a listed task may need revision before validation, execution or new capture can use it.
Inspect each entry's `issues`: damaged task directories and symlinks are reported
without hiding healthy tasks; incidental regular files are not tasks. Listing exit 0
means enumeration succeeded, not every record is valid.
A directory containing only task documents can also have no CLI contract. The missing
contract diagnostic keeps this visible without deciding whether the record was never
created or was lost. Continue through the workspace's document entry, or recover a
contract that was expected; do not create placeholder records to clear the diagnostic.
The CLI does not infer a task title, acceptance or completion from Markdown files.

New checkpoints use `summary`, `next` and `blockers` for hypotheses, observations and
remaining work. The former optional `loop` input is no longer accepted. Saved version-2
checkpoints with that metadata remain readable and unchanged; it grants no authority
or completion. The host owns iteration, budgets and continuation decisions.

Checkpoint input optionally accepts `responsibility: {owner?, reviewer?, recipient?}`.
Values are trimmed, nonempty single-line labels of at most 160 characters. Omit the object
when updating ordinary progress to preserve the latest readable checkpoint's labels; pass
`{}` to clear them, or an object containing only the roles to retain. An unreadable latest
checkpoint supplies no inherited roles. The task list, context and prepared handoff expose
these recorded labels, not authenticated users, permissions, approval or accepted handoffs.
Optimistic browser retries that omit the object use the original readable editing basis;
a competing assignment cannot be acknowledged as that save.

`task list` and unselected `status` default to 50 summaries; `--limit` accepts 1–200.
A 256 KiB content budget can shorten a page. Pass the returned `nextAfter` as
`--after NAME` until it is null. Copy the cursor exactly; unusual on-disk names are
encoded so damaged entries cannot prevent continuation. IDs are ordered lexically, not by recency. Reads
are sequential and names are bounded in memory; concurrent filesystem changes do
not form a consistent snapshot. A known task needs no listing: use `context ID`,
or `task show ID` when current configuration is unavailable.

`task show` returns the current contract and full latest handoff, plus a page of
revisions in lexical filename order. Its `--limit` and `--after` apply to revisions;
the default is 50, maximum 200, with a 256 KiB revision-content budget. Corrupt,
unreadable or oversized revisions appear individually in `issues` without hiding
healthy entries. Oversized entries remain on disk for direct inspection at the
reported path. Pagination and diagnostics never repair, remove or approve history.

`task list` does not require configuration or available source roots. With valid
configuration, unavailable source roots do not hide saved context, attachments or
receipts: `context` reports the source error, `evidence list` reports unknown local
binding, and `reconcile` returns unknown applicability. Execution, new checkpoints
and attachment capture still require current inputs. Retired source/check references
also leave current applicability unknown without hiding historical observations or
handoffs; revise the agreement against the current configuration before new work.
Invalid task structure must be
repaired first. Unreadable task references leave `taskDigest`
null in context and applicability unknown in reconciliation; restoring access is
required before execution or new capture. Historical artifacts remain inspectable.

`evidence list` can inspect saved attachments even without valid configuration or
a readable current contract. It checks each archive's identity and integrity while
reporting an unknown local binding and its cause. It neither reconstructs the missing
contract nor grants permission to resume an operation.

If the newest checkpoint is corrupt, unreadable or misidentified, `context` returns
`reconcile-required`, a diagnostic in `changes` and `checkpoint: null`. It does not
silently select an older note. Reconstruct current facts, then save a reviewed new
checkpoint if useful; its sequence advances past the damaged entry, which is retained.
The write result includes `previousCheckpointIssues`. This repairs continuity only,
not a corrupt contract, an unreadable checkpoint directory or an abandoned writer lock.

Task requirement creation, revision, acceptance-plan and consumer-scenario editing are independently enabled with `--allow-task-writes`; see [local review](local-review.md#record-or-revise-a-requirement).

Use `review --allow-checks` to independently enable reviewed project check execution, status and cancellation. Commands inherit OS permissions; plan comparison and durable operation IDs do not provide a sandbox. See [local review](local-review.md#run-reviewed-project-checks).

`task handoff ID [--focus discover|contract|build|verify|learn] [--locale en|zh-CN]` returns a read-only continuation for the intended existing agent. Default Markdown or explicit JSON; no dispatch or authority grant. See [local review](local-review.md#continue-a-requirement-with-the-existing-agent).

Handoffs automatically locate existing project-owned guidance and candidate Skill
roots in the coordination workspace and selected sources (up to sixteen roots).
`engineeringNavigation` records known direct entrypoints, bounded guide/catalog hashes and
candidate directory locations, not guide, catalog or Skill bodies. File reads are limited
to 256 KiB per file and 2 MiB overall; directory contents are not enumerated. Explicit
context and source exclusions apply. Follow the applicable original guidance and use
existing host capabilities; a directory does not establish activation or permission.
Navigation changes invalidate an inspected handoff, not the task's semantic binding.

`review --allow-workspace-setup` independently enables preview and first-time creation of an explicit source map through workspace browsing. Existing configuration is never replaced; fixed-task review rejects this flag. See [project setup](local-review.md#connect-an-existing-project-without-hand-writing-json).

Shared check definitions can be registered or revised with `review --allow-check-writes` in workspace mode; see [local review](local-review.md#register-or-revise-check-definitions). This does not enable execution.

Observation capture is available with `review --allow-attachments`; see [local capture](local-review.md#save-an-observation-with-existing-local-artifacts). This independently permits local file preview and archival, not execution or acceptance.

## Native session continuation

`task continue ID --host codex|claude --session UUID` prepares a read-only continuation
command. Its returned `--run` command requires the operation UUID, context digest,
exact launch digest and an interactive macOS/Linux terminal. Host settings and permission enforcement remain
native. `task host-operation ID --record UUID [--json]` inspects saved process state and
archive integrity without configuration or replay. See [native terminal continuation](local-review.md#continue-in-a-native-terminal-session)
for exact scope, unknown-state recovery and unqualified host/session boundaries.

`task sessions ID --host codex|claude [--source SOURCE --after CURSOR --claude-sdk PATH]` explicitly reads one bounded native metadata page. Claude requires the explicitly selected trusted installed Agent SDK package directory. `task continue` accepts `--source SOURCE` for a declared task directory. Browser metadata reads require `--allow-host-read`; for Claude also select `--claude-sdk PATH` at startup. No native turn is started; see the local review guide.

Browser native continuation: `review [ID] --allow-host-turns --codex-socket PATH`. Both flags are required. Find matching sessions on an existing private, user-owned Unix endpoint. Explicitly opt in to attach an unloaded session; submission requires the held session to remain idle. Prepare and inspect native policy before submission; no daemon is started. See [local review](local-review.md#continue-an-existing-codex-session-in-the-browser) for one-shot operations, approvals and unknown recovery.

## Prepare a requirement proposal and carry its investigation

```sh
clinx task handoff feature --purpose requirement --json
clinx task continue feature --host codex --session UUID --purpose requirement
```

`--purpose requirement` fixes the focus to `contract` and prepares a task-level request for
one strict `clinx-requirement-proposal` final answer. It cannot be combined with feedback,
scenario, verification, work-item or investigation-input selections. An explicit different
focus is rejected. Preparation retains the original intake and exact saved decisions,
supplies local material hashes, and asks the agent to distinguish technical investigation
from necessary business decisions. It neither dispatches AI nor saves a proposal, edits
code, runs checks, changes mode or expands authority. Native launch still requires the
existing explicit `--run` workflow; these instructions do not create a sandbox.

To update a proposal after an investigation, both commands accept
`--requirement-investigation JSON` with `{"operation":"UUID","reportDigest":"SHA256"}`.
This option requires `--purpose requirement`. It selects one intact, completed report
from a requirement-proposal question input on the same task. The exact operation, report
digest, original proposal identity and ordered questions are checked; cited file bytes
are inspected again. No latest operation or ancestor report is inferred. Changed or
unavailable citations remain explicit historical gaps. An unsaved decision finding
does not become a recorded user answer, and preparing a new proposal does not adopt it.

The selector is distinct from native predecessor references and from
`--investigation-previous`, which continues `--purpose investigate` with the same immutable
`--investigation {"id":"UUID","digest":"SHA256"}` input. A fact-only investigation can
still be the exact source for a requirement update; a report with remaining system gaps
should continue investigation first. Request records and terminal command arguments
retain the selector, and preparation and launch recheck the selected context. Missing,
damaged, cross-task or digest-mismatched archives fail rather than silently dropping it.
Omitting the new option preserves the prior request shape.

Proposal reading and adoption are available in the local workbench, not a separate CLI
adoption command. The structured path reads the selected completed browser-native reply;
copied and terminal replies are not imported. The proposal supports the agreement's
title, outcome, scope, invariants and non-goals, plus optional existing verification and
scenario declarations. Each proposed field needs a source citation or exact saved-decision
reference; source-byte matching is not proof of correct interpretation.

Any unresolved proposal question blocks adoption. A current, supported proposal can be
reviewed and adopted with one explicit task revision, preserving original intake text,
mode, authority, sources, context, decisions and work items. Retained intake becomes
`reviewed`; adoption does not execute work or record acceptance. Stable submission
identity allows exact read-only recovery after an uncertain response; it is not permission
to replay a write. See [requirement understanding](local-review.md#review-ai-requirement-understanding-without-copying-fields)
for source changes, URL-only intake and recovery limits.

## Select feedback for task continuation

`task handoff ID` and `task continue ID` accept optional `--feedback REPORT`. This reads the selected report on the same task and binds its history and latest reference inspection through the continuation digest. Native preparation retains the selector in its operation input and command. Changed selected context requires preparation again; selection does not update feedback state or authorize a repair. See [selected feedback continuation](feedback.md#carry-a-selected-report-into-native-continuation).

To retain the feedback version already inspected, also pass `--feedback-selection JSON` with
exactly `sequence` and `digest`. Use the specific feedback read's latest sequence and
`latestEventSha256`, the SHA-256 of the original latest-event bytes. This selection requires
`--feedback`; changed history is rejected before preparation, including changed bytes at the
same sequence. The workbench carries these values without a new user field. Existing calls
that supply only the feedback ID continue to read its latest history.

## Select a consumer scenario for continuation

`task handoff ID` and `task continue ID` accept `--scenario SCENARIO`. The selector
must name a current declaration. The continuation retains its entry, preconditions,
steps, expected results, recovery, target, mapped check IDs and bounded related
observation/feedback locators. Explicit observation associations stay separate from
unassigned condition-overlap candidates. Archived bytes and remote targets are not
checked by this metadata selection; inspect relevant records before use.

The selector and inspected context remain bound through terminal and browser-native
preparation and submission. Changes to task inputs or listed metadata require new
preparation. Unknown scenarios are rejected. If an explicitly selected feedback report
names a different scenario, review the conflicting selections first. Unassigned feedback
is allowed but does not establish a relationship. The selected scenario ID survives the
128 KiB inline-context limit in the original task locator. Selection neither runs checks
nor changes mode, scope, authority or feedback state.

`review --allow-source-relocation` independently enables previewed location changes for existing source IDs in workspace mode, preserving inputs, checks and prior configuration bytes. See [source locations](local-review.md#move-an-existing-source-to-another-checkout). It does not enable execution.

`verify ID --run --work UUID` explicitly associates a check attempt with a confirmed browser AI work record. It retains a normal execution record and returns its ID; the results page can follow this work’s linked attempts. Original task/project bindings and execution authority still apply. Older work without a retained task binding cannot acquire this relationship. See [work/check association](local-review.md#associate-checks-with-ai-work).

For a candidate-specific check, pass `--candidate JSON` with `--run`. Use the
exact candidate `id` and `digest` and, for runtime checks, its exact
`observation: {id,digest}`. `--work UUID` can be supplied with `--candidate`:
work identifies the check attempt's origin, candidate identifies its target.
Unavailable or changed archives are refused before execution. The browser's
candidate check plan and receipt recheck preserve the exact selection; a recheck
never infers a newer candidate.

The runner supplies `CLINX_VERIFICATION_CANDIDATE` (selection JSON) and
`CLINX_VERIFICATION_TARGET` (JSON with `candidateManifest`, optional
`observationManifest`, and optional `capture` paths). Unbound checks receive
neither variable. A run-only check with a selected observation writes a fresh
`{version:1,records:[...]}` HTTP capture to `capture` using that observation's
existing selector layout. Read the archived manifest and its exact originals
for expected artifact identities; do not maintain a second mutable expected
manifest. The check must verify its actual consumer behavior and bracket the
assertions with the target capture. Clinx recomputes the capture's relationship
to the selected artifact and instance inside the actual check window. Missing,
old, damaged or mismatching captures leave candidate-specific conclusions
unresolved even if the command exits zero. Ordinary source-bound checks are
source evidence, not runtime attestation. Captures are local observations, not
an independent security boundary or business acceptance.

The original command results are retained. Candidate results show explicitly
associated receipts with their digests; history is never automatically selected
or renewed. Candidate feedback may continue native repair, but automatic
task-level rechecks cannot verify an unselected successor. Register the successor,
observe its actual runtime and use the same check with its exact selection.

## Experience candidate records

`candidate producer ID --record UUID` reads the exact confirmed work identity.
`candidate add ID --file PATH` archives agent-prepared components, build declarations, originals and entries. `candidate observe ID --file PATH` imports existing HTTP captures; neither command executes builds, deployment or network requests. `candidate list ID [--record UUID] [--limit N]` and `candidate observations ID [--record UUID] [--limit N]` inspect bounded local archives. Use exact returned digests in version 3 delivery progress. Missing acceptance conditions do not block candidate registration. See [the browser guide](local-review.md#experience-a-selected-candidate-and-report-a-problem) for selection, freshness, feedback and recovery semantics.
