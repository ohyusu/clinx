# Local activity observations

[简体中文](../zh-CN/metrics.md)

`clinx metrics` is a read-only report of local records. It supplies data for evaluation,
not a productivity score. The current workbench does **not** automatically collect
interaction events, understanding time, human active time or review effort.

```sh
clinx metrics --json
clinx metrics feature --json
clinx metrics feature --locale zh-CN
```

Without a task ID, the report reads only the optional local event index and needs no
configuration. Selecting a task requires its readable configuration, agreement and
referenced context. It selects events using the current task binding digest and adds
existing receipt, observation, feedback and native Goal accounting metadata. No project commands are executed,
no files are written and no network requests are made. Exit zero means a report was
returned; inspect issues and truncation separately.

## What the numbers mean

| Field                              | Recorded fact and limit                                                                                                                                                                                                       |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `events.phases`                    | Event categories for understanding, operation, recovery and review. A category does not establish that the user understood or reviewed anything successfully.                                                                 |
| `recordedDurationSumMs`            | Sum of durations explicitly supplied by event producers. `null` means no duration was observed, even if untimed events exist. Intervals may overlap; this is not active human time.                                           |
| `durationObservations`             | Number of records with a duration; a recorded zero is distinct from an unknown duration.                                                                                                                                      |
| `outcomes.receipts.recordedBusyMs` | Union of available run intervals, merging overlaps and excluding gaps. It is not delivery elapsed time, waiting time, human effort or time saved. Missing measurements remain `null`. Invalid backwards intervals are issues. |
| Receipt counts                     | Recorded check observations for the bounded subset whose full task/context digest matches the current task. Source applicability, artifact integrity and acceptance are not checked.                                          |
| Evidence and feedback counts       | Historical observer assertions and recorded feedback states on the task, including earlier task versions. They are not current acceptance or verified resolution.                                                             |
| `issues`, `truncated`              | Data quality and coverage limits for each source. Zero returned records is not proof that no records, failures or effort exist.                                                                                               |

The event index inspects at most 4,096 entries, 16 KiB per entry and 8 MiB in total.
Receipt discovery inspects at most 64 entries, 256 KiB per receipt and 4 MiB total;
observations and feedback retain their existing 64-entry, 256 KiB index limits.
Bounded subsets are not an exhaustive or transactionally consistent history.
Reports do not silently substitute a newer passing run or promote observations to claims.

## Recorded native Goal accounting

A task-scoped report includes `nativeGoals`. It reads existing native Goal archives across task revisions, checking the parent delivery, native input binding, retained observations and their integrity. Up to 16 delivery directory entries are inspected; ordinary turns and older bounded deliveries are not included. The aggregate counts each confirmed observed Goal once, not each turn or refresh. Acknowledgements alone are not usage observations.

`observedGoals` and `unobservedDeliveries` describe the inspected native delivery subset. Missing or inconsistent observations are excluded, with issues and truncation reported separately. `recordedTokens` and `recordedTimeSeconds` are sums of the host-reported cumulative counters from qualifying snapshots; `null` means no usable measurement, not zero. They are historical, not live usage, billed tokens, monetary cost, elapsed delivery time, human effort or acceptance. No additional event or raw trace is written, no host connection is opened, and no session, prompt or goal identity is returned. Workspace-only reports leave `nativeGoals` null.

## Minimal local event foundation

The internal `recordMetric` API accepts the generated `metric-event-input` schema:
fixed action, surface, phase and outcome enums; optional bounded duration/count; and an
optional scope digest. There is no free-text payload, file path, prompt, task name,
user identity or native session identifier. Records are written only when a caller
explicitly invokes this API, under `.clinx/metrics/events/` with private file permissions.
This event API has no automatic UI producer or network exporter. No existing user workflow requires event recording. The optional archive ledger below has separate consent and retention.

Malformed or unreadable event content is represented by counts, never echoed in the
report. Digests and timestamps remain potentially linkable metadata; inspect reports
before sharing. Local files are not tamper attestation. Changing an agreement can put
older events outside a current-task report; the workspace report retains their counts.

## Optional archive observation ledger

Collection is off by default. Configure it explicitly with a JSON file containing
`{"enabled":true,"retentionDays":30}`. Preview the configuration and apply the exact digest.
Select an existing local record with a JSON file containing
`{"taskId":"feature","kind":"native-skill-read","recordId":"UUID"}`.
Replace UUID with the exact archived record ID. The other supported kinds are
`resource-decision` and `resource-review`.

```sh
clinx activity configure --file activity.json --json
clinx activity configure --file activity.json --apply --digest REVIEWED_DIGEST --json
clinx activity capture --file observation.json --json
clinx activity capture --file observation.json --apply --digest REVIEWED_DIGEST --json
clinx activity status feature --json
clinx metrics feature --json
```

The private SQLite ledger validates the original archive, then commits the source
receipt, cursor and facts in one transaction. The same source identity cannot be
counted twice; a changed source is rejected rather than substituted. Adoption,
reported helpfulness and native read classifications remain separate observations.
A matching native read classification is neither proof of invocation nor causal
evidence of improvement. Missing measurements remain unknown.

Facts distinguish occurrence time (nullable), source-recorded time and ledger
recorded time. The default 30-day retention can be configured from 1 to 365 days.
Reports exclude expired payloads; explicit writes perform cleanup, and
`purge:true` on configuration removes captured facts while retaining opaque
deduplication receipts. Original work, resource and host records are not deleted.
Removing an original archive does not retroactively purge the separately selected
ledger facts. Stop local writers before manually removing the ledger database
if a complete reset is explicitly desired. This also removes deduplication history.

No prompt, completion, private note, command output, file path or native session
ID is stored in the ledger. Digests may still be linkable; review them before
sharing. There is no automatic collection, provider stream connection or team
upload. Capacity is bounded to 16,384 source receipts and 32,768 facts, with
at most 4,096 facts aggregated in one report; issues and truncation remain visible.
This is a local archive capture and reporting path, not a complete provider
telemetry or organization analytics service.

## Minimum controlled team pilot

Use comparable tasks and predefined acceptance criteria across Web, service and client
work. Include unsuccessful and interrupted attempts, setup, waiting, review and repair.
Keep role, project difficulty, model access, tooling and observation window comparable.
Predeclare a baseline, allocation method, measurement method and stopping rule.

| Measure                   | Required independent observation                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Human active effort       | Observed or participant-recorded active intervals by understanding, operation, recovery and review; pauses and concurrent work handled explicitly. |
| Delivery elapsed time     | Agreed start/end milestones and external waits; distinguish unavailable or incomplete delivery.                                                    |
| Intervention and recovery | Actual human requests, repeated explanations, failed attempts and recovery work, including work outside clinx.                                     |
| Result quality            | Independent acceptance against real consumers, escaped defects, severity and subsequent repair effort.                                             |
| Resource cost             | Model/tool costs and setup/maintenance effort on comparable terms, including missing data.                                                         |

Clicks, page views, test counts, model completion messages and saved feedback states
cannot establish comprehension, time saved, requirement completeness, production
quality, causal improvement or superiority to another product. See the
[evaluation protocol](evaluation.md) before making an efficiency claim.
