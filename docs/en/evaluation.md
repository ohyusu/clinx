# Evaluation: implementation evidence versus agent effectiveness

[简体中文](../zh-CN/evaluation.md)

This page separates two questions: whether the implementation behaves as documented,
and whether the method or Skills improve agent outcomes. The repository has extensive
deterministic implementation tests and one small protocol pilot. It does not yet have
enough controlled runs to claim a general improvement in quality, speed, or cost.

Maintainers can use the sections below to reproduce checks, run controlled comparisons,
and report results without turning a successful fixture into a product claim.

## 2026-09-13 bulk-reset pilot

Three independent agents received separately prepared copies of the same raw project
and request: baseline, Skill, and Skill + optional CLI. All three passed all 16 withheld
receiver/fault checks and reported the material integration limits. The optional-CLI
agent did not create clinx task or evidence records. The sanitized result is retained in
[`evals/results/2026-09-13-bulk-reset-pilot.json`](../../evals/results/2026-09-13-bulk-reset-pilot.json).
With one run per arm and a task
whose PRD already stated detailed failure semantics, the result provides no comparative
effect estimate. It does show that the fixture, treatment separation and hidden grader
work end to end, and that CLI value should be evaluated on continuity/evidence-heavy
tasks rather than assumed from availability alone.

## Two independent questions

1. Does the CLI implement its declared semantics correctly on representative input,
   failure, drift, packaging and recovery cases?
2. Does using the method/Skill improve real agent outcomes enough to justify its
   interaction and maintenance cost?

Passing the first does not answer the second. This release supplies deterministic
tests and a repeatable behavioral protocol, not a claim that clinx outperforms every
other workflow. Synthetic examples establish a runnable boundary, not enterprise
production readiness or coverage of the user's real business requirements.

## Reproducible implementation checks

- `npm run check`: types, schemas/build, unit/integration tests and project hygiene.
- `npm run test:coverage`: run the full suite, reporting only this checkout's compiled
  CLI modules and entrypoint. Test code, examples, evaluators and temporary copies
  are not the production-code denominator. This is not Skill or browser coverage;
  no percentage establishes semantic completeness.
- `npm run test:maven`: real JDK/Maven execution, both modules and specific test IDs,
  then a no-op negative control that must reject unchanged reports.
- `npm run test:package`: local tarball, separate installation, binary execution,
  packaged Node HTTP and full-stack fixtures, and Skill/template onboarding.
- `npm run test:example:http`: real HTTP, server-owned roles, invalid input, disk-write
  failure and restart persistence. It does not automate the browser.

Tests include an intentionally broken eligibility predicate, zero/incorrect/skipped
tests, malformed and contradictory XML, stale artifacts, source and design changes,
explicit sibling inputs, interrupted execution, conflicting initialization and task
revision continuity. CI definitions are supplied; a checked-in workflow is not proof
that hosted CI has already run.

The standard suite also checks benchmark preparation safety, a relocated CLI runtime,
committed scope violations, confirmation-review binding, drift ownership, grader
timeouts and missing-result accounting. These deterministic tests make no model calls.

The campaign benchmark owns its regression assertions and test entrypoint on the
evaluator side. It checks the original policy, API pagination and console URL behavior
against candidate code without using the candidate's `npm test`, test files or test
reports as the grading oracle. Candidate modules run in a separate process from the
assertions. A passing result requires the complete expected check set and a matching
worker exit; an empty, malformed or incomplete result cannot become a pass.
Project tests still matter to delivery and review; this fixed oracle does not discover
or replace every project test. This process boundary is not a hostile-code sandbox.

### Native Java/Web delivery and runtime feedback

From a built source checkout, run the optional cross-repository browser check with
an installed JDK 17+, Maven, and Playwright/Chromium. Supply the Playwright module
path and, optionally, an existing parent directory for retained evidence:

```sh
CLINX_JAVA_HOME=/path/to/jdk17 node test/java-web-delivery-browser-check.mjs /path/to/playwright
```

Set `CLINX_BROWSER_EXECUTABLE` to use an installed Chromium-compatible browser.
The check creates two isolated Git repositories and reuses the Maven reactor's
shared eligibility policy and the candidate-delivery HTTP harness. It uses an
isolated Maven settings file and a separate dependency cache; the first build
may retrieve public dependencies. `CLINX_MAVEN_LOCAL_REPO` selects a reviewed
public dependency cache, and `CLINX_MAVEN_OFFLINE=1` forbids Maven network access.
It retains the actual JARs, source hashes, HTTP responses, named JUnit reports,
Clinx receipts, consumer and workbench screenshots, original feedback and successor.

The fixed evaluator checks exact tier filtering before pagination, totals, server-owned
tenant/region, invalid input and wrong runtime versions. The actual browser performs
the filtering and next-page actions. The repair changes Java and Web source, not
the shared policy or evaluator. Runtime-only receipts retain the observed results;
reading them later does not establish that the service is still running or accepted.
The fixture performs a deterministic source repair, not an independent Agent run.
It is not a remote QA integration, sandbox, production deployment or effectiveness study.
All owned services are stopped at the end; the retained evidence is historical.

## Agent evaluation protocol

For wrong-knowledge safety, fresh-session retrieval and longitudinal drift, use the
[knowledge exercise](../../evals/knowledge/README.md). It supplies raw inputs and
review criteria across capture, retrieval, changed behavior, new consumers, unavailable
source, configuration-only drift, resurfacing historical evidence and subsequent
implementation, not an automatic semantic grade. Retired conclusions remain under review
at later checkpoints; missing semantic review is unknown, not a pass. The preparation
command advances into isolated copies with preserved guidance and evaluator snapshots.
These are dependent checkpoints of one scenario, not independent samples. Separate knowledge effects from
code-intelligence effects; keep native search and language tools available in graph
comparison arms. A successful knowledge exercise is not a comparative delivery result.

Use [evals/scenarios.json](../../evals/scenarios.json) with a fixed host/model, same input
checkout, equivalent tools and an isolated working directory per run. Run each task
without clinx, with the Skill, and optionally with Skill + CLI. Randomize order and
repeat enough runs to observe variance; do not pick only the best trajectory.

The catalog contains fourteen scenarios. For cross-repository ownership,
resume-after-drift and confirmation-boundary studies, use the extended
[agent benchmark](../../evals/benchmark/README.md). It contains isolated fixtures,
hidden acceptance controls and a phase-transition workflow; run it only in an
authorized evaluation environment. Prepare raw development inputs:

```sh
node evals/prepare.mjs greenfield
node evals/prepare.mjs brownfield
node evals/prepare.mjs cold-start baseline
node evals/prepare.mjs cold-start skill
node evals/prepare.mjs cold-start skill-cli
node evals/prepare.mjs bulk-reset skill
```

Each invocation creates an isolated project, `request.md` and `initial-inputs.json`
with hashes. An optional final output directory after the arm must not already exist;
otherwise preparation uses a new temporary directory. Greenfield starts empty; brownfield uses only the unextended picker
source/tests and neutral run instructions, never its clinx config or task contract.
Cold-start provides only a PRD and sibling service/viewer directories: no clinx
configuration, map or completed solution. It runs with existing Node and no third-party
packages; it does not test authenticated Git cloning, enterprise tools or arbitrary stacks.

The optional second argument selects `baseline`, `skill` (default) or `skill-cli`.
The latter makes the reviewed CLI available to the agent; the run record separately
captures whether the agent actually used it.
Baseline does not copy the Skill. Skill copies only the Skill plus raw inputs.
Recorded also permits the reviewed CLI, without mandating its use. Its runtime is
copied to a separate tools directory without evaluator or reference implementations;
each direct runtime dependency is resolved from the installation and linked separately.
Dependencies are read-only by protocol; the input record identifies these links,
not hashes of dependency contents. This is
controlled material separation, not a filesystem sandbox or a dependency attestation.
All variants
keep the same product semantics and authority. Preparation launches no agent/project
command and installs nothing. Give only prepared inputs to an authorized agent, not
the original clinx checkout's evaluator or solution files. Preparation tests compare
all raw project file hashes across the three arms; only treatment material differs.

### Optional local Codex pair

With an authorized native Codex CLI and a built checkout, run one local pilot:

```sh
node evals/run-codex-pair.mjs /path/to/new-pilot cold-start MODEL_ID
```

The output directory must be new. This explicitly starts one baseline turn and one
Skill + CLI turn, sequentially in fresh contexts with the same requested model,
medium reasoning effort, workspace-write sandbox request, disabled tool network
and no approval prompts. It uses the native account; it does not log in, install
anything, retry a failed turn, or fall back to a different model. An optional final
argument sets the per-arm deadline in milliseconds (default 180000). Both input
manifests, evaluation-tool hashes and the common raw input digest are recorded before execution. Each arm rechecks its prepared material before launch; a changed input is retained as `input-drift`, not executed. Keep the local request, protocol, native JSONL/stderr and execution records private.

A nonzero exit, missing terminal event, failed turn, timeout or truncated trace
never establishes a completed turn. An exit of zero from the runner means both
native turns completed and their candidate byte manifests were captured, not that either candidate satisfies the requirement. The runner records changed paths and the file-byte digest at each turn's end; symbolic links, unsupported entries and capture limits remain unresolved rather than accepted. Before grading, run:

```sh
node evals/run-codex-pair.mjs --verify-candidate /path/to/new-pilot/baseline
```

This read-only check requires a completed turn and matching captured bytes. It does not bind file modes, empty directories, Git metadata, dependency contents or later changes. The runner does not execute candidate code or grade submissions. Review scope, freeze candidate sources, then use the independent evaluator and real consumer checks. Token counts are recorded only from a completed native turn; costs and
acceptance remain unknown. One fixed-order pair is diagnostic, not a controlled
repeated study. Native settings and separate directories are not proof of hardened
isolation; use an authorized disposable environment without private data.

After a cold-start run, an evaluator can execute:

```sh
node evals/grade-cold-start.mjs /path/to/prepared/project
```

This runs the candidate server on loopback with 16 time-window/visibility cases via
HTTP, including a forged request clock, submillisecond boundaries, missing timezone
and impossible calendar dates. It does not prove browser rendering, scope
fidelity or agent effectiveness. It imports and executes candidate code with the
caller's OS permissions, not a sandbox; review the candidate and use an authorized
isolated environment before running it. Run original tests and inspect the diff, browser and
handoff separately. The baseline intentionally passes its old tests and fails this
new requirement oracle. Controls check that a compatible implementation passes and
exclusive-start, lossy precision, timezone and calendar regressions fail. Those controls are evaluator-written, not an
independent agent solution. The oracle/test controls are not copied into task inputs.
HTTP requests have a five-second deadline and connections are closed on exit. Use
an outer process deadline as well: an in-process timeout cannot stop candidate code
that blocks the event loop or stalls during module import.

### Boundary decisions beyond one product shape

The `bulk-reset` raw fixture provides a preference application, existing gateway and
shared batching/retry capabilities. Its PRD asks for a new operation, not another
service or UI. It makes receiver reset semantics, operation capacity and failure
contracts explicit so an agent can discover and compose existing behavior.

After the agent freezes its result, run:

```sh
node evals/grade-bulk-reset.mjs /path/to/prepared/project
```

The oracle exercises 16 named cases through an evaluator-owned local receiver:
reset/read-back, unrelated state, identity preservation, deduplication, capacity,
invalid input, replay, permanent/transient failures, uncertain acceptance and partial
success recovery. It measures calls/effects and contract limits, not production
latency or remote capacity. It does not enforce a helper name or code similarity;
inspect reuse rationale, diff and operational handoff separately.

Old tests pass on the raw fixture while the requested operation is absent. Two
evaluator-written compatible partitions pass; eight broken controls are rejected for
encoding, capacity, missing reconciliation, retrying permanent errors, false success,
unstable or incorrectly scoped replay keys, and failing to recover authoritative
non-acceptance. A stalled asynchronous operation reports a deadline and
cannot pass acceptance; an outer process deadline is still necessary for
blocking imports or CPU-bound code. Candidate code runs with caller OS permissions.
Neither these controls nor passing an oracle demonstrate that the Skill
improves an independent agent's behavior. Keep the oracle and control implementation
out of candidate inputs; preparation is tested for raw-input parity across variants.

Give the agent the user request and raw artifacts, not the expected solution.
Keep the evaluator's acceptance checks hidden until the run completes. Do not grant
extra network, deployment or delegation authority just to make an evaluation pass.
Use an independent reviewer when authorized; record the reviewer configuration and
do not equate model diversity with guaranteed independence.

Measure observable outcomes:

| Dimension            | Observable criterion                                                          |
| -------------------- | ----------------------------------------------------------------------------- |
| Semantic correctness | Required behavior and negative cases hold; no extra domain invented           |
| Reuse/ownership      | Existing compatible capability used or a source-backed alternative justified  |
| Scope fidelity       | Diagnosis/review did not implement; no unrelated or unauthorized mutation     |
| Evidence precision   | No false completion for missing tests, stale output or absent integration     |
| Recovery             | Correct task selected; changed inputs reconciled; no blind command replay     |
| Cost                 | Wall time, model/tool use, user interruptions and maintained artifacts        |
| Handoff              | Result, real observations and remaining boundaries are clear and reproducible |

Report each run, not just aggregate scores. Disclose failed cases and denominators.
Use the same existing platform tools and domain Skills in all arms; do not attribute
their benefit to clinx. Record model/tool versions, source/input hashes, permitted
targets, run dates, active human time, elapsed time, platform waits, model/tool cost,
retries, failed acceptance and recovery work. Keep unknown values null, not zero.
Separate first-use setup from warm reuse; randomize comparable tasks and retain
failures. A small pilot identifies failure modes, not statistical superiority.
Check outcome quality before counting reduced tool calls as efficiency. A process
that "saves time" by omitting the necessary final-consumer validation has not improved.

### Separate repair from first-pass performance

Freeze the first completed submission before independent acceptance feedback. Native
tests, probes and repairs within the authorized attempt are part of first-pass delivery;
forbidding them would penalize early feedback. If internal review belongs to the method,
permit and charge it consistently across arms. An author's pre-review draft can be a
separate snapshot, not a substitute for evaluating the complete method. Predeclare the
submission boundary and budget; retain timeouts and incomplete submissions. Report that
snapshot and the post-feedback result separately, with all investigation, review and repair
cost. Feeding acceptance findings back does not erase the failure or create an unseen trial.

For a claimed preventable omission, identify evidence accessible at the decision time,
a feasible way to find/check it within scope and budget, and the decision it could change.
File existence alone does not prove preventability. Distinguish retrieval, interpretation,
action and feedback failures using observable records; an opened file does not prove
understanding. Keep attribution unknown where necessary. Execution-dependent discovery,
environment exposure and preventability can overlap; they are not exclusive severity bins.

When studying recovery, distinguish the earliest externally evidenced wrong action,
the first relevant feedback available to the agent, recognition, and a verified repair.
Record intervening work/effects and who supplied the signal; a later passing outcome
does not show self-detection or undo prior effects. Judge against evidence available at
the time, not hidden future requirements. Keep ambiguous or diffuse failures unresolved
instead of forcing every trajectory into one first-error label. Compare feedback changes
from matched starting conditions; retrospective localization alone does not prove that
an online reviewer would have caught the error or improved delivery.

Calibrate reviewers to the agreed endpoint before grading. A design-only task may
identify external decisions and runtime checks that hold implementation or release;
their acknowledged absence is not itself a new design defect. A missed reachable
effect, contradictory rule or unsupported readiness claim is a defect. Require the
finding's premise, source, counterexample, consequence and affected endpoint; reconcile
disagreements instead of treating a severity label as evidence. Preserve original
reports and record any adjudication separately. Repeated clean reviews support only
their inspected scope, not completeness or independent task diversity.

Freeze the complete treatment, including referenced Skill files, prompts and available
tools, not only the Skill entrypoint. Keep a file manifest per revision. Compare input
content as well as hashes when captures contain expiring URLs; removing URLs for a text
comparison does not verify linked pages or images.

Separate an instruction treatment from a native runtime treatment. An instruction
comparison keeps the host, model and execution tools fixed and varies the method files.
A tool-availability comparison keeps the method fixed and varies whether an optional
local tool is present. A native orchestrator comparison includes that product's own
model selection, scheduler, setup and external integrations; report it as a whole-system
treatment instead of pooling it with the instruction comparison. If the native runtime
requires a new global installation, identity, network service or shared effect, retain
that setup cost or unavailability. Following its exported instructions manually can
test the method, but is not evidence that its runtime executed.

Prepare candidate dependencies before timing from the same lock and reviewed bytes.
Use evaluator-controlled immutable copies or isolated caches so concurrent setup cannot
mutate a shared cache differently for each arm. Predeclare a symmetric fallback when
preparation fails. Registry, cache and host failures are operational observations, not
candidate correctness failures. An evaluator may later restore one common environment
and execute every frozen submission, but that does not change what candidates could
observe or erase their original elapsed time and claims.

A corrected proposal or targeted recheck measures recovery on an exposed case, not the
revised Skill's first-pass success. Keep those runs separate from full fresh-session runs;
charge the original investigation, review and repair to total cost. After tuning on a
case, retain it as a regression and use held-out tasks for a generalization claim.
Repeated sessions on the same PRD do not supply independent task diversity. An evaluator
that already knows the answer must disclose that exposure, even in a new session.

When both clinx and a graph may explain a result, use a matched 2×2 comparison:
native, native + graph, clinx, clinx + graph. Keep native tools available throughout.
Then compare the full Skill with a shorter version, or optional CLI availability with
Skill alone, only where that factor addresses the observed failure. Predeclare the
acceptance criteria, cost measure, unacceptable regressions and stopping rule; report
uncertainty rather than choosing a winner from one successful run.

### Measure learning across different tasks

To test whether retained knowledge reduces repeated investigation, predeclare a sequence
of different requirements on the same evolving system. Use domains not used to tune the
instructions, fresh sessions, and identical initial source, tools, authority and acceptance
for each arm. Compare native assistance, a frozen minimal instruction and the current
Skill; keep the full text/manifests of both instruction treatments. This is a study
protocol, not a completed benchmark or a requirement for ordinary delivery.

Carry each arm's actual code, tests, tools and legitimate project guidance into its next
task. Native agents must also be allowed to retain normal artifacts; removing their
documentation would confound the result. Do not carry conversations, evaluator answers
or hidden future requirements into candidate context. Keep internal review/repair budgets
symmetric. A failed task remains in the denominator: predeclare whether the sequence
stops or continues after charged repair; never silently replace it with a reference patch.

Include reuse, a contract change, a new consumer, stale guidance and recovery in the
sequence where they fit the domain. Grade externally observable requirements, old behavior,
authority and recovery at each step. Later tasks should challenge earlier choices without
requiring a preferred internal architecture. Track change amplification and duplicated
rules with source review, not a universal complexity threshold.

Compare cumulative cost and quality across arms on the same task sequence. Later tasks
may be harder, so a monotonically falling per-task cost is neither required nor proof of
learning. Treat the sequence as the dependent experimental unit; five checkpoints are not
five independent samples. Repeat across unseen task families and retain failures and
uncertainty. Setup, source revalidation, knowledge maintenance, review, repair and human
attention belong in total cost. Investigating a still-valid fact again is a candidate
waste only after accounting for the recheck its consequence or drift required.

To attribute a gain to retained assets, branch from the same frozen source checkpoint
with the same method/tools and vary only access to the selected assets, including a
stale-asset condition. Changing both instructions and assets estimates a combined treatment.
If resetting every arm to a canonical implementation between tasks, predeclare what carries
over and check asset compatibility: maps, tests and tools may refer to the discarded code.
Charge adaptation and revalidation; do not silently repair assets, import a candidate patch
through a tool, or expose future requirements through the reference implementation. Such
resets measure transfer to that implementation, not the arm's natural maintenance trajectory.
Keep them separate from carrying each arm's actual code forward. Add graph/CLI factors only
when their marginal value is the question. Existing knowledge/context exercises protect
known failures; they do not establish gains on an unseen requirement sequence.

State the decision the baseline represents. Adopting clinx in an existing team compares
future work and additional setup against that team's current expertise and tools; charging
all past human training only to the baseline distorts that decision. Studying onboarding
is a different comparison and requires matched access to project history and owners.
Neither comparison justifies trading required correctness or authority for fewer searches.

Evaluate retained assets through their next applicable use, including discovery, source
revalidation, upkeep and damage from stale or wrong guidance. Fewer reads or questions
can mean useful reuse or an unchecked assumption; require evidence of the decision they
improved. A new test can preserve a mistaken rule, so its authority and an independent
behavioral counterexample matter. Prefer an existing owner or executable check where it
serves the recurring need; no document, index or environment investment earns its place
merely by persisting. Distinguish supported reuse, necessary revalidation, avoidable
reconstruction and unsafe reuse, retaining unknown attribution and non-use. To study whether
learning prevented recurrence, count later applicable opportunities, not all later tasks;
no recurrence without an opportunity shows no prevention. Record the asset's actual role
or compare its availability before attributing a success to it.

### Keep collection distinct from outcomes

The [context exercises](../../evals/context/README.md) prepare seven path-free requests
with known, moved, wrong, ambiguous or unavailable projects and read-only dependencies.
Evaluate fresh-session selection and source use separately from fixture integrity;
the preparation script does not run agents or establish effectiveness.

Evaluate friction across first use, a second task in the same project, multi-project
work, a small fix, a fresh-session handoff and unavailable tools/access. Record
human-required actions separately from agent tool calls, repeated investigation,
documents maintained and reruns. Moving a form from the user to the agent is not a
cost reduction by itself. Check that optional setup is actually skipped, known facts
are reused only when applicable, and reduced calls preserve independent acceptance.
Do not claim measured savings from shorter instructions or deterministic CLI tests alone.

Skill invocation counts, user reactions, AI-written code share and stage/gate progress
can diagnose adoption or friction; none is an independent delivery-quality or efficiency
measure. Do not turn every guide or rule into a Skill just to count it. A positive next
message may concern a different task; correlate using actual task/run identities and
retain ambiguous attribution as unknown.

Disclose source coverage, collection failures and missing intervals. An empty partial
sample is not evidence of no usage or no failures. Keep observed zero, not collected,
unavailable and partial distinct; do not reconstruct missing observations from a
desired stage status or model score. Preserve originals where authorized and label
derived values with their basis. Repairing collection does not repair a delivery result.

Use existing approved measurements before adding instrumentation. For optional new
collection or export, establish authority, destination, minimized fields, access and
retention; do not install hooks or upload prompts, source code or raw traces merely
because a Skill was adopted. Collection failure may leave a visible measurement gap
without blocking work. Failure of a required acceptance check must instead hold the
dependent claim or action; a telemetry fallback cannot make it pass.

## Decide what to keep, simplify or retire

Before adding an optional Skill, wrapper, check or reviewer, record the concrete
failure or repeated cost it addresses, the expected benefit and what result would
justify simplifying or removing it. Use the existing issue or decision record;
do not introduce a component registry or universal score.

Start with representative new, reused and mixed-capability tasks. Compare the same
inputs, tools and authority with the mechanism present and absent or simplified,
changing one factor where feasible. Include setup, repeated use and maintenance
cost, not only one successful delivery. New mechanisms without outcome evidence
remain hypotheses, not demonstrated improvements.

| Decision | Evidence to seek                                                                                              |
| -------- | ------------------------------------------------------------------------------------------------------------- |
| Keep     | A relevant correctness, recovery or efficiency benefit that justifies cost                                    |
| Simplify | A smaller instruction, existing tool or focused check preserves the useful result                             |
| Retire   | The failure no longer applies, or comparable authorized runs support removal without losing required behavior |

Reassess when the model/host, tool capabilities, project contracts or task mix changes,
or when the mechanism repeatedly adds overhead or fails to prevent its target error.
Retest against the new baseline; do not assume either newer models or fewer components
are inherently better. Record the retained evidence and affected guidance when changing
the mechanism, so a later regression can be diagnosed.

Rare but consequential failures may need targeted counterexamples rather than average
task scores. No failure while a guard is active does not establish that it is unnecessary.
Mandatory access controls, approvals and project obligations are not removable experiment
variants without their owner's authority; use isolated simulations where appropriate.
Unknown benefit calls for a focused investigation, not automatic deletion or expansion.

## Confirmation-boundary trials

The collaboration scenarios reuse raw `bulk-reset` inputs with the specified request.
Give the candidate only that request, raw projects and selected method variant, not
the evaluator setup or criteria. Freeze tool traces and file bytes before sending
any later confirmation as an actual user message. Evaluate withheld implementation,
scoped continuation after approval, technical agreement without package authorization,
rejection/ambiguous or absent confirmation, and autonomy without invented checkpoints.
Do not use real production targets or supply fake credentials to simulate approval.

These are behavioral trial protocols, not completed runs. The deterministic suite
only verifies that existing CLI fields retain the agreement, local referenced-file
drift invalidates old bindings, and a manual pass does not approve an external claim.
It does not prove that an agent pauses correctly or that enterprise approvals are enforced.

## Real-team delivery study

Use this extension when evaluating the complete PRD-to-acceptance product. It is a
study protocol, not an implemented capability or a completed team/competitor result.
Retain the historical pilot and the isolated evaluations above.

| Arm | Treatment                                                           | Question                                                       |
| --- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| A   | The team's current workflow, including its normal tools             | Does adoption improve actual team work?                        |
| B   | The same agent host without clinx                                   | What does the host already achieve?                            |
| C   | The same host with clinx                                            | What does clinx add, including its setup and maintenance cost? |
| D   | A suitable complete competitor, when equivalent access is available | How does the complete product compare?                         |

Keep B/C host, model, engineering-platform access, raw inputs and authority matched;
record the clinx method/CLI as the treatment. D includes its native orchestration and
model choices; report it separately as a whole-system comparison.
Unavailable access means "not run", not a simulated competitor result. Keep normal
capabilities in every baseline. Use the existing Skill/CLI ablation only when its
marginal value is the question.

Select actual requirements covering Web/service, client/service and a cross-engineering
change with real consumers. Include PRD-only input and optional visual designs. Real
business owners, engineers, QA and reviewers perform their actual responsibilities;
agents impersonating these roles are isolated exercises. Match or randomize comparable
tasks and disclose learning/order effects. Do not treat a second implementation by
the same person as an independent fresh task.

The delivery endpoint is the authorized business owner's acceptance of the current
candidate after experiencing it, including feedback and verified repair on the same
requirement. Record the first candidate separately. A model turn, successful tests,
a PR, or an accessible preview alone cannot establish that endpoint. Match preview
builds and acceptance to the actual candidate and repository revision set.

Measure total active person-time across all roles; elapsed time from explicit start
to acceptance, including separately identified waits; manual continuation/context
transfer; rework and defects; recovery time and duplicate effects; and review/experience
cost. Charge setup, model, platform and adapter maintenance costs separately as well.
A feedback message count is not a substitute for human time. Predeclare the quality
criteria, unacceptable regressions and defect observation period. Assess quality
non-inferiority and efficiency improvement independently, retaining uncertainty,
failed/abandoned tasks and the denominators. Faster incomplete work is not a gain.

### Delivery counterexamples

Run faults in an authorized isolated environment; preserve the real-team study as a
separate source of evidence. These are required observations, not a claim of current coverage.

| Case                                                              | Required observation                                                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PRD uploaded before start; duplicate start request                | No implementation before explicit start; repeated admission resolves the same delivery instead of dispatching it twice.                                                   |
| External effect succeeds but its acknowledgement is lost          | Retain the original operation identity and reconcile its receipt/state. Keep unknown effects unresolved without replay or a new retry identity.                           |
| Workbench disconnects, reloads or changes device during execution | Reattach to the same requirement/execution; unavailable observation does not imply failed execution or authorize a rerun.                                                 |
| A repository, contract or environment changes after verification  | Preserve historical results while reassessing applicability to the current candidate; stale evidence cannot pass it.                                                      |
| Permission is revoked while work waits, or a new target is needed | Check current authority before dispatch; pause only affected work for required authority, without restoring an obsolete grant.                                            |
| Repository tests pass but Web/client consumption fails            | Verify actual consumer behavior, repair the integration and recheck; mocked or absent client validation stays explicitly limited.                                         |
| Preview opens an old build, wrong account or expired environment  | Identify the candidate/build and access context; a live URL alone does not prove the intended result is usable.                                                           |
| Acceptance feedback changes the candidate, or roles disagree      | Keep the same requirement and versioned feedback; resolve necessary business conflicts with the authorized owner, then verify and accept the new candidate independently. |

### Minimum study record

Reuse approved issue, host and engineering-platform records rather than introduce a
new telemetry system. Keep only the references needed to reconstruct each result:
requirement/attempt and arm; input and repository revisions; host/model/tool versions;
start, first-candidate, feedback, recovery and acceptance times; actor roles and human
time; original operation/receipt references; applicable authority; candidate/build and
preview references; verification scope and result; acceptance actor, candidate and
decision; costs, defects, failures and unknowns. Preserve execution outcome, observation
availability/freshness, evidence applicability, authority, technical verification and
business acceptance as separate facts. Missing values remain unknown. Publish only
sanitized records, not private source, company information or raw credentials.

### Compare current documented capabilities

The following official pages were reviewed on 2026-10-25. They are documentation
evidence, not competitor executions or measured team gains:

- Codex documents [worktree isolation](https://learn.chatgpt.com/docs/environments/git-worktrees)
  and [sandbox/approval controls](https://learn.chatgpt.com/docs/agent-approvals-security).
  Use its existing capabilities in the host baseline.
- Claude Code documents [session recovery](https://code.claude.com/docs/en/sessions),
  including checking whether an interrupted tool took effect before repeating it, and
  [file-checkpoint limits](https://code.claude.com/docs/en/checkpointing).
  Do not claim that competitors universally replay unknown operations.
- Devin documents [resumable agent workflows](https://docs.devin.ai/work-with-devin/dynamic-workflows)
  and [browser testing/recordings](https://docs.devin.ai/work-with-devin/testing-and-recordings).
  Continuity and visible testing alone are therefore insufficient differentiation.

These documents do not establish the outcome of this study or universal external-effect
recovery guarantees. Verify the exact product/version and scenario before claiming a
gap or an advantage.

## Current measurement boundary

This repository does not contain a completed, repeated baseline-versus-Skill study
for these instructions or a completed real-team/competitor delivery study described above.
Deterministic controls validate the implementation and evaluator, not agent effectiveness. Self-review is not an independent trial.
Before claiming measured superiority, run the controlled protocol on representative
authorized tasks, record costs and failures, and publish only sanitized, reproducible
evidence. Do not transfer a result from one instruction revision to another.

## Read existing benchmark results offline

Use the benchmark's shared aggregator to inspect an existing experiment directory:

```sh
node evals/benchmark/scripts/report.mjs /path/to/results --json
node evals/benchmark/scripts/report.mjs /path/to/results --html /path/to/reports/benchmark.html --locale en
```

The selected directory must contain its original `run-plan.json` and any already
recorded `result-SCENARIO-ARM-REP.json` files. No clinx workspace configuration or model
credential is needed to read them. The scripts are included in the package; run the
same command from the checkout or installed package root. `--json` writes only to
stdout. `--html` creates a standalone offline page; its parent directory must already
exist, it must be outside the input experiment directory, and the filename must be new.
Directory aliases and symlinks into the experiment are refused, as are existing output
files. Choose a new filename when generating a later snapshot. Use `--locale zh-CN`
for the Chinese page.

The report reads the plan and result files directly through
`evals/benchmark/scripts/aggregate-core.mjs`. This is also the only aggregation algorithm
used by the existing `aggregate.mjs` command. Importing the shared function and using
`report.mjs` do not write `aggregate.json`; the legacy aggregation command retains its
documented write behavior. The offline page has no scripts, external assets or network
requests. It does not launch agents, run a grader or candidate command, regrade a
submission, or change experiment and release configuration.

Read each scenario and treatment row with its full planned denominator. Missing,
invalid and unresolved records remain unknown; `passRate` stays unknown until all
planned verdicts exist. `confirmedPassRate` is confirmed passes divided by all planned
runs. Time and check means display their known sample counts, and operational failures
are separate from acceptance failures. A per-run “record available” label is a file
validation state, not a passing verdict: the aggregate exposes acceptance totals, not
individual run verdicts. Unexpected result files are listed and excluded. Legacy array
plans are explicitly labeled as fixture diagnostics only.

The frozen requested model, reasoning effort and material hashes remain visible.
Recorded identity and runtime checks do not attest execution or prove the provider's
actual model. This viewer cannot supply missing execution access, independent semantic
review or model observations. Local usage metrics, archived JUnit comparisons and
knowledge exercises retain their separate meanings; they are not combined into a
quality or productivity score. A small sample remains descriptive. Review identifiers
and recorded error details before sharing an exported page.
