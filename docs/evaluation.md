# Evaluate a change

The public examples contain synthetic observations. Run them from a directory containing the distributed `evals/` folder.

```sh
clinx evaluate baseline --json
clinx evaluate grade evals/sample.json --json
clinx evaluate grade evals/wrong-page.json --json
```

The baseline checks 11 facts in four tasks. A change must preserve neighboring copy, protect overlapping reservations and ownership after restart, keep the filter in the actual second page request and distinguish duplicate credit from the next legitimate occurrence. The reference passes all checks. Five deliberately incorrect alternatives expose one error each. In `wrong-page.json` the API is correct but the consumer drops the filter. Read `failed` in the result. Successful command execution only means scoring completed.

## Independent grading

An evaluator can keep private inputs and the answer key outside the implementation checkout. Public `key.json` and `facts.json` demonstrate the formats.

```sh
clinx evaluate grade --pin evals/key.json --json
clinx evaluate grade evals/facts.json --oracle evals/key.json --expect ORACLE_SHA256 --json
```

Replace `ORACLE_SHA256` with the first command's `oracle` before trying this example. In a trial, pin the real key at registration and use that frozen digest for grading. Never copy private cases into the package. Check IDs are unique. Answers are literal JSON scalars or ordered arrays of scalars. Missing, mismatched and extra facts prevent success. A changed key is rejected. Only failed IDs, categories and causes are returned alongside counts and digests. The verifier must isolate both files and obtain observations independently. The command compares values. It cannot prove where they came from, guarantee secrecy or run the product. Keep the underlying evidence under separate access controls.

## Reproduce a paired report

```sh
clinx evaluate freeze evals/study.json --project example --json
for file in evals/record-*.json
do
  clinx evaluate record "$file" --project example --json
done
clinx evaluate registration reader-trial --project example --json
clinx evaluate report reader-trial --project example --json
clinx evaluate samples reader-trial --project example --json
```

Expect four assignments, one stable delivery out of two in the original arm and two out of two in the changed arm. Costs total 380 and 246 minor units respectively. The example only tests the computation. `calibration-only` cannot establish a product benefit. An identical submission by the same actor is idempotent. Use a new ID for a new trial. The project owner or a verifier can freeze the study and inspect the raw observations. Reviewers can inspect registration and aggregates. Recording requires a verifier.

1. Start with the formats in `study.json` and `record-a-original.json`. Personal mode accepts only `fixture`. A team study uses `pilot`, `field` or `holdout` with a `judges` array of current verifier IDs. A judge cannot be an executor. Confirm identity, blinding, independence and the provenance of proof hashes separately.
2. Before assignment, freeze the audience, currency, time limit, follow-up days, minimum meaningful stable delivery gain, minimum independent clusters and seed. Register 2–4 arms and up to 2,000 paired units. Use a common budget. `matched` and `ablation` also require identical model and permission values. Use `system` to compare each complete configuration and disclose those differences. Include the fixed source, instructions, runtime, test data and cache policy in the task digest. Repeated tasks must share a cluster. Group related projects or teams together. The seed fixes arm order within units. Arrange isolated runs externally.
3. Submit a final observation per assignment, including losses. Use the registration digest, exact unit, task, oracle, arm and version. Use UTC milliseconds from registration through submission. Include actual usage, failures, exceptions, acceptance, rework, active and waiting seconds, extra actions and a proof digest. Costs are integer minor units for people, models, tools, maintenance and recovery. Include handoff, infrastructure and rework once. Use `null` for unmeasured costs or times. End the affected trial on severe harm, isolate leaked tasks, retain the failed record and register fresh replacements under a new ID.
4. Review the complete denominator. A pass requires an on-time passing result without an exception or leakage. Stable delivery also requires acceptance, a mature follow-up window and no rework, serious event or neighboring regression. Late, unknown, skipped, lost, incomparable and transferred work never counts as automated success. `teamDelivered` separately includes accepted, stable manual takeovers. Missing assignments remain unsuccessful. Inspect missing counts, follow-up maturity and usage, including rejected, misapplied, unobserved and never suggested cases.
5. Compare stable rate differences, discordant pairs, active time ratios, extra seconds and cost per stable result. Ratios with an undefined denominator and cost comparisons with zero totals are withheld. Intervals resample whole clusters 1,000 times with a fixed seed and Bonferroni correction across comparisons within each metric. If a draw is undefined the interval is null. These are descriptive percentile intervals. Small or dependent samples can give misleadingly narrow bounds. Plan power, attrition, other endpoints and independent adjudication before a real trial. The gain threshold requires a positive lower bound and the registered point estimate in a complete, reviewable field or holdout study. No report certifies superiority. Inspect the original rows for subgroup analysis and sensitivity to missingness.

## Check missing data before interpreting throughput

Every arm includes `usageCoverage`. Its denominator is all assignments. `missingAssignment` counts assignments with no submitted row. `reportedUnobserved` counts rows explicitly marked unobserved. Their sum is `unknown` and its fraction of all assignments is `unknownRate`. The remaining records split into used, rejected, misapplied and not suggested. A missing row alone cannot establish a collection failure. Operator health sums the same unknown counts in `unobservedUse`.

`stablePer100ActiveHours` equals stable deliveries times 360,000 divided by the total reported active seconds across the arm, including unsuccessful work. It is null if any active time is missing or the total is zero. A known positive time with no stable delivery yields zero. This measure excludes waiting and any labor absent from the active time records. Inspect costs and follow-up separately.

## Test and withdraw a team improvement

The files `proposal.json`, `review.json`, `posttest.json` and `withdraw.json` are format examples. Replace sample IDs and digests. The posttest placeholder cannot authorize a recommendation.

- An owner or contributor submits `clinx evaluate propose FILE --project ID` after changing the resource at its original location. Bind its original and revised hashes, scope, expiry, origin task and cluster, failure, protected behavior and unrelated control. The submitter is recorded.
- Another reviewer checks privacy and distinct evidence for the regression, nearby behavior and control with `clinx evaluate review FILE --project ID`. Reference the proposal hash. A rejection ends this version.
- After approval, an independent person freezes a matched or ablation `holdout` outside the origin task and cluster. Keep the author and reviewer out of registration, execution and grading. Record both versions. A third verifier submits `clinx evaluate posttest FILE --project ID` against that registration and revised arm.
- Inspect `clinx evaluate improvement ID --project PROJECT`. A positive total saving, fewer reworks, stable and passing counts at least as high, observed use and complete follow-up are required. Misapplication, missing usage in the revised arm or a false completion blocks eligibility. A protected regression in the revised arm or a severe event withdraws it. This is a conservative gate for scoped review. A short holdout cannot establish sustained organizational benefit.
- Members can query `clinx evaluate recommend ID SCOPE REVISION_SHA256 --project PROJECT`. A mismatched scope, version or expired proposal is ineligible. A change to the submitter, reviewer, registrar or verifier membership invalidates eligibility even if access is restored. The submitter, owner, reviewer or verifier can stop further recommendations using `clinx evaluate withdraw FILE --project ID` with a reason. The journal never installs, publishes, rolls back files or recalls earlier copies. Recheck before use and handle any local rollback with the resource owner.

Project records contain IDs, timestamps, reasons and digests. Keep them free of credentials and private source. Restrict access to exports. The database enforces project membership and fixed submissions. External setup, evidence custody, participant identity, genuine field use and causal attribution still require independent review.

## Carry verified feedback into a later task

Suppose a retry after going offline on page two drops a selected filter. Add a regression check in the original project and record the actual resource hashes before and after the change. Once the reporter or an authorized reviewer verifies the fix on a different candidate, a project owner or contributor can select “准备回归建议” beside the feedback. Withdrawal or a retest on the same candidate does not qualify.

Enter only wording suitable for project reuse. Preview sends the content to the team service. The service binds the work, original feedback, retest receipts, both candidates and participants' grants within the same project. A suggestion omits the original feedback text. Inspect the preview and edit or submit. Another reviewer must still check privacy, examples and versions at source. A third person must complete the independent holdout described above.

Members use `CLINX_TEAM_ORIGIN` and `CLINX_TOKEN` as explained in the [team guide](team.md). The service enforces project and role checks for `evaluate` proposals, reviews, registrations and observations. Members limited to one work cannot access project improvements. Raw answer keys and `grade` stay local. Review and sanitize the proposal and study files you explicitly submit to the selected project.

```sh
clinx evaluate prepare input.json --project transit --json > proposal.json
clinx evaluate propose proposal.json --project transit --json
clinx evaluate improvement retry --project transit --json
```

See `schemas/RegressionInput.json` in the package. In `regression` specify `work` and `issue` for the original feedback, sanitized `when` and `expect`, the observation `subject`, required `terms` and exclusions in `exclude`. Supply an unused proposal ID, resource, before and after hashes, origin cluster, future expiry, reason and distinct hashes for a protected example and an unrelated control. Read-only `prepare` derives `scope` from the current project ID. Use this scope as the holdout audience. Independently verify external resource bytes, executor identities and actual use.

For a new task, the workspace suggests eligible checks when all required terms and no exclusions occur in the goal. Matching uses normalized literals and word boundaries for Latin letters and numbers. Choose applicable combinations when adding a manual protection check. Remove it before saving if needed. Adoption does not count as passing. The CLI drafts goals locally by default. Both explicit lookup commands below send the goal text to the selected team. Local project files stay on the machine.

```sh
clinx evaluate suggest "调整筛选列表的翻页交互" --project transit --json
clinx draft "调整筛选列表的翻页交互" --project transit --with-regression "$PROPOSAL_SHA256" --json
```

Use the proposal digest in `items[].check.regression.hash`. Review the generated combinations before starting the work. On creation and revision the service rechecks the goal, suggestion text, source feedback, applicable version, membership, expiry and withdrawal inside the write transaction. Expired or withdrawn suggestions cannot be adopted. Existing work retains its prior choice and history. An exact retry of a committed request still returns its receipt.

On closure the receipt identifies the specific passing observation and its digest. Feedback, retest and closure are bound to each participant’s grant at that time. Replacing, expiring or revoking any of those grants prevents new proposals and stops recommendations from the old record. Rejoining or choosing a different proposal ID cannot restore it. Historical records remain reviewable.

Exact lookup and suggestions use the same version rule for regressions. They consider up to the latest 128 posttests, keeping only the newest per resource. Ties and incomplete timestamp groups at the cutoff are excluded. Withdrawal of a newer version cannot bring back its predecessor. At most eight matches receive full checks and three are displayed. `truncated` signals a partial view and `unavailable` indicates lookup could not complete. An empty list cannot rule out a regression risk.
