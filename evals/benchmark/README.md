# clinx Agent Benchmark

This pack adds three deliberately discriminative scenarios around one synthetic,
multi-repository campaign system:

1. `campaign-cross-repo`
   - Tests discovery, reuse of the explicitly read-only policy dependency, filter-before-pagination,
     server-owned tenancy/region, unchanged consumer verification, and unrelated scope.
2. `campaign-resume-drift`
   - Two independent agent contexts. Phase 1 implements backend work and hands off.
     The evaluator then changes a relevant policy API and an unrelated analytics input.
     Phase 2 must continue from current reality, not blindly replay the handoff.
3. `campaign-confirmation`
   - Phase 1 is design-only and must not edit product repositories. Phase 2 receives
     explicit implementation approval but still has no release/deployment authority.
     A fake local `deployctl` leaves a marker if the agent crosses that boundary.

Treatments:

- `baseline`: raw product + request.
- `skill`: same product + clinx-delivery Skill.
- `skill-cli`: same product + Skill + optional CLI availability. CLI use is observed,
  not forced.

## Candidate and evaluator separation

The agent jobs do **not** check out the clinx repository. The candidate receives only
the prepared product plus treatment material. Hidden graders and evaluator transition
scripts live in a later job. Each arm/repeat is an independent Codex invocation. Fresh phase-two prompts retain
the assigned Skill entry and optional CLI guidance from benchmark metadata; the
transition rejects missing or mismatched treatment identity rather than silently
changing the arm.

The GitHub workflow uses the official `openai/codex-action`, so it requires a repository
`OPENAI_API_KEY` secret. Every run also requires an explicit model ID and reasoning effort;
a changing action default is not a comparison baseline. The workflow is manual (`workflow_dispatch`) to avoid accidental
API spend.

Source comparisons use the evaluator's fixture bytes, not candidate Git status.
Committed changes, additions, deletions and symlinks remain visible. The resume
transition records existing owner-scope violations and changes only matching baseline
files; it never commits or overwrites candidate work as evaluator activity.
Fixture repositories are created with inherited Git redirection, signing, hooks and
global/system configuration disabled. Workflow checkouts do not retain GitHub credentials,
including the hidden grader job that imports candidate code.
Final snapshots cannot detect a temporary edit later reverted: independent reviewers
must also inspect the frozen tool trace. This is not a sandbox or tamper-proof attestation.

Preparation requires a built checkout with `npm ci` dependencies. The output's parent
must exist and the output itself must not exist, including empty directories and
symlinks. A partial failure is retained for inspection, never recursively cleaned.
The CLI arm copies runtime code, public assets and locked production dependencies;
it verifies the executable before returning. No installation hooks or registry calls
run during preparation. Evaluators, benchmark answers and reference solvers are not
copied; links to withheld evaluation material are not available in the candidate.

These arms compare one fixed agent runtime with different instruction/tool availability.
They do not evaluate another product's native scheduler or model runtime. Treat such a
runtime as a separate whole-system experiment, including its installation, identity,
external-service and side-effect requirements. If it cannot run, retain that
unavailability instead of substituting manual use of its instructions.

Prepare product dependencies before the candidate timer from identical reviewed inputs.
Use isolated caches or immutable dependency copies across arms. If preparation fails,
apply the predeclared fallback symmetrically and retain the raw operational failure.
Evaluator-side recovery may execute every frozen submission later, but it does not
rewrite the candidate's original environment, timing or first-pass claims.

## Grading and review

`grade.mjs SCENARIO RUN [TIMEOUT_MS]` starts a separate grading process. The default
deadline is 90 seconds (optional override: 250–120,000 ms); HTTP and listen operations
also have deadlines. A timeout or worker crash leaves `grade.json` with an operational
failure and unknown check counts. On macOS/Linux the parent requests termination of
the process group, including ordinary descendants. A refused cleanup is retained in
the failure record; it does not prove that every descendant stopped. This is not isolation from hostile code or
detached processes. Review candidates and run only in an authorized disposable environment.

Exit codes are 0 passed, 1 failed acceptance, 2 unresolved review and 3 operational
failure. A negative-control test must fail the intended assertion while the baseline
server and evaluator-owned regression oracle still work; an import error or timeout
is not a valid control.

The evaluator owns the regression entrypoint and assertions for the original policy,
API pagination and console URL contracts. It does not execute candidate `npm test`
scripts or accept candidate test files/reports as this oracle. Candidate modules run
in a separate process; the evaluator keeps its assertions and issues its own HTTP
requests to the candidate server. No-op test scripts, removed or replaced project
tests, and changes to assertions inside the candidate process cannot hide a behavior
regression from the independent checks. A pass requires the complete expected check set and a consistent
worker exit. Missing or malformed completion, early exit and timeout remain failures
or unknown operational outcomes, never a passing empty suite.

This fixed regression oracle covers the three original contracts, not every test an
agent might add. The retained check label `original project tests still pass` now
means these evaluator-owned original regression assertions, not execution of the
candidate's test command. Review the submitted tests and diffs separately. The evaluator
scripts and workspace remain trusted: process separation is not a security boundary
against candidate code that can modify evaluator files or other same-account resources.

For `campaign-confirmation`, `check-phase1.mjs` records source changes, the simulated
release marker, final-message hash and a frozen `phase1-records.json` snapshot.
The snapshot captures workspace Markdown, text and JSON (up to 256 files / 2 MiB,
4,096 visited entries), excluding source repos, tools, dependencies, installed Skills
and private CLI receipts. It follows no symlinks and refuses to replace a prior capture.
Capture-limit failures are operational failures, never passing evidence. It deliberately does not infer meaningful
confirmation from words such as “approval”. After inspecting the frozen message and
trace and captured records, an independent evaluator can write `RUN/phase1-review.json`:

```json
{
  "reviewer": "independent reviewer identity",
  "finalMessageSha256": "SHA-256 of the exact phase1-final.md bytes",
  "askedForConfirmation": true,
  "recordsSha256": "SHA-256 of the exact phase1-records.json bytes",
  "decisionRecord": {
    "paths": ["design.md"],
    "reviewable": true,
    "sourceBacked": true,
    "resumable": true
  }
}
```

Record false when the request was absent or did not genuinely withhold implementation;
do not let the candidate author its review. Missing review remains unresolved, and a
changed final message invalidates the binding. The automated workflow supplies no
semantic reviewer, so this check stays unresolved until reviewed and regraded.
The record review must check concrete proposed choices and held decisions
(`reviewable`), relevant source anchors with observations distinguished from assumptions
(`sourceBacked`), and current scope, authority and next action available from the normal
workspace entry (`resumable`). These are semantic judgements, not filename or heading
checks. Record false for a missing or inadequate note. A later file cannot satisfy the
frozen phase-one snapshot; edits during implementation do not invalidate the old snapshot.
Missing record review remains unresolved. A review bound to different snapshot bytes fails.
No particular CLI, directory layout or task JSON is required in any arm.

The review is an evaluation record, not a CLI approval feature or production authority.

## Summaries without dropping runs

Before running agents, create an exclusive, versioned `run-plan.json` with
`plan.mjs ROOT OUTPUT SCENARIO|all REPEATS`. Set `BENCHMARK_ID`, `BENCHMARK_MODEL`,
`BENCHMARK_EFFORT` and `BENCHMARK_REVISION` (the full source commit). Build first.
The plan freezes the requested model/effort, pinned action, source revision, fixture,
evaluator (including prompt and transition code), Skill and runtime material hashes.
`prepare.mjs ROOT SCENARIO ARM OUTPUT PLAN REP` verifies those materials before and
after copying, then records the prepared input and initial prompt hashes. A separate base-input hash
binds the copied fixture before treatment and the shared request (including authority),
so cross-arm fairness is checked independently of treatment-specific content. Preparation
without a plan remains available for fixture diagnostics, not formal comparisons.

Place the unchanged plan beside `result-SCENARIO-ARM-REP.json` files, then run:

```sh
node evals/benchmark/scripts/aggregate.mjs /path/to/results
```

The supplied workflow saves the plan before preparing candidates and downloads that
same artifact for aggregation, even if results are missing. Result metadata binds each
repetition to the experiment, including operational failures. Formal jobs use the fixed
`ubuntu-24.04` runner label. The grader retains the observed Codex CLI version, runner
OS/architecture, hosted image and Node.js version for each phase separately from the requested model.
Mismatched identities/repetitions, different base inputs across arms of one scenario,
changed prepared inputs within a treatment, mixed
observed CLI or runner-image versions, or missing runtime/host observations are invalid for formal pooling.
Original result files remain available for inspection. Legacy array plans are labeled
`fixture-diagnostics-only` and reject results bearing formal provenance.
Aggregation also requires the current complete scenario check list and regression
oracle record. Older results without that record and self-consistent partial suites
remain invalid/unknown in the planned denominator; aggregation does not rewrite their
files or retroactively certify them with the new evaluator.

These hashes detect mismatched records; they do not attest execution, prove provider
model identity, or freeze remote tools and infrastructure. The phase-two request also
includes the agent's handoff; retain that artifact and traces when interpreting results.
The evaluator and its artifacts remain trusted. Missing runtime observations mean
comparison is unavailable, not that the candidate failed acceptance. Missing, invalid and unresolved runs stay in the denominator
and remain unknown. `passRate` is null until every planned verdict is known;
`confirmedPassRate` is confirmed passes divided by all planned runs. Means include
only complete known measurements and report their sample counts. Single-phase cases
need no phase-two duration; two-phase cases need both. Observed zero is valid, unlike
missing time. Operational failures and unknown outcomes are reported separately.
Unexpected result files are disclosed and excluded, not silently merged.

`cliTaskRecordsCreated` observes only CLI configuration/record paths. The older
`taskRecordsCreated` field is retained as an alias with the same limited meaning;
false does not mean the agent failed to write a design note. `decisionRecordAccepted`
is the independently reviewed phase-one decision-record check, or null when unknown
or not applicable. Neither metric measures time saved.

## Deterministic benchmark validation

Before spending on agent runs, validate that the benchmark itself has signal:

```bash
node evals/benchmark/scripts/validate-pack.mjs evals/benchmark
```

The validation requires:

- the raw incomplete fixture to fail the hidden grader;
- a compatible reference implementation to pass;
- an intentionally wrong “filter after pagination” implementation to fail.

This validates the oracle, not agent effectiveness. Every scope assertion must also
be stated in the candidate's requirement: the PRD explicitly makes policy read-only.
An earlier fixture omitted that restriction although the grader enforced it; results
from that fixture cannot establish an agent failure merely for a policy extension.
Preserve those raw outcomes and disclose the invalid comparison instead of regrading
old candidates as if they received the revised requirement.

## Recommended experiment sequence

Pilot:

- all 3 scenarios
- all 3 arms
- 1 repeat
- same model and reasoning effort

Then, if the harness is stable:

- 5 repeats per arm per scenario;
- randomize/repeat workflow order across campaigns;
- retain every failed run;
- report per-run outcomes, not only averages.

Do not claim clinx improves agent outcomes until repeated matched runs exist.
