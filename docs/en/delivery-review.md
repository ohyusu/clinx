# Review a delivery and its consumer scenarios

[简体中文](../zh-CN/delivery-review.md)

Use this view when a reviewer needs to understand the requirement, available evidence,
remaining work and handoff without navigating several JSON files. The agent prepares
the records from the actual task. A small task can still use the Skill and an ordinary
handoff without configuring the CLI.

## Open the selected work

With an existing configured workspace and task:

```sh
clinx delivery feature
clinx delivery feature --json
clinx delivery feature --receipt .clinx/runs/RUN/receipt.json --to ../feature-review.html
clinx delivery feature --receipt .clinx/runs/RUN/receipt.json --to ../feature-review.zh.html --locale zh-CN
```

Replace the ID and receipt with actual returned values. `--root` selects the workspace;
`--receipt` is workspace-relative, or absolute inside it. `--to` is relative to the
invoking cwd. Its parent must exist and the file must be new; existing files and
symlinks are never replaced. Without `--to`, no files are written. The view never runs
project commands, uploads data or starts a server. Opening the HTML requires no network.

The page includes the agreement, selected claim, mapped obligations, scenario procedures,
check observations, handoff, observer assertions and next actions. It supports narrow
screens, keyboard navigation, filtering obligations and printing. HTML labels can be
English or Simplified Chinese. Original record text is not translated or rewritten.

Generate the export outside declared source inputs. Writing a report into a bound
source directory changes that directory and can stale the receipt immediately.
The page contains task and observation text. Review it before sharing; no automatic
redaction or publication occurs. An exported page is a point-in-time snapshot, not a
live monitor. Regenerate into a new file after relevant changes.

## Read the result accurately

| Display             | Meaning                                                              | Next decision                                                      |
| ------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------ |
| No selected receipt | No claim assessment, even if passing receipts exist on disk          | Select the relevant run explicitly                                 |
| Supported / current | This receipt supports the selected declared claim at assessment time | Review other claims and actual consumer gaps                       |
| Failed              | A relevant check recorded a failing observation                      | Inspect the reason and retained logs before repair                 |
| Stale / unknown     | Prior evidence cannot support a current passing claim                | Inspect changed or unavailable inputs                              |
| External obligation | Independent observation or decision remains outside the CLI verdict  | Use the project's actual browser, device or platform tools         |
| Observer pass/fail  | A saved assertion discovered from metadata                           | Inspect the named record with `evidence list`; reconcile conflicts |
| Saved next action   | A handoff note bound at its capture time                             | Check current facts and authority before acting                    |

Only one explicitly selected receipt and claim are reconciled. The task's default
claim is used unless `--claim` is supplied. Other claims remain visibly unassessed.
No newest-pass selection, receipt merging, attachment promotion or completion score
is inferred. A successful local check can coexist with a failed consumer assertion;
both remain visible. Unreadable selected receipts produce an issue and unassessed
obligations, not an empty green report.

Exit zero means the view was returned. It does not mean acceptance. Machine callers
read `delivery.receipt.state`, `delivery.receipt.verdict` and `delivery.obligations`.
Use `reconcile` when the caller needs verdict exit codes: supported 0, failed 1,
unresolved 2. Invalid task/configuration, usage or export errors return 3.

## Retain reusable consumer scenarios

An optional `scenarios` array in a task agreement links existing QA procedures to
the same obligations. Each scenario has a unique ID, title, surfaces, actual entry,
preconditions, steps, expected effects, recovery and obligation IDs. Example fragment:

```json
{
  "scenarios": [
    {
      "id": "persist-recommendation",
      "title": "Reader submits and reloads a recommendation",
      "surfaces": ["web", "service"],
      "entry": "Open the reviewed loopback application for this run",
      "preconditions": ["Use an isolated data file and the demo reader identity"],
      "steps": ["Submit a valid title and author", "Reload the browser"],
      "expected": ["The saved recommendation remains visible"],
      "recovery": "Stop the owned server; retain or remove only its isolated data",
      "obligations": ["http-state", "browser-journey"]
    }
  ]
}
```

This is a fragment, not a complete task. The runnable
[reading-list agreement](../../examples/reading-list/clinx/tasks/reading-list/contract.json)
contains a full example. Reuse project-owned cases and reference their maintained
detail in task `context`; avoid copying a large QA catalog. Bind relevant data recipe,
configuration and design bytes through `context` or source inputs when they affect
acceptance. Do not store credentials or real personal data in scenario fields.

Supported surface labels are `web`, `service`, `dynamic-client`, `ios` and `android`.
They describe the intended consumers; they do not install or attest a runtime.
Entries and recovery steps are text, never automatically executed commands.

A scenario may declare a `target` with four required nonblank fields: `identity`,
`revision`, `environment` and `dataIdentity`. Omit the entire object when unknown;
partial targets are rejected. The overview counts declared targets and target gaps,
not verified environments. Target changes alter the task binding just like scenario
steps. These declarations are separate from the actual target recorded in an
observation or feedback report. Matching labels do not establish remote identity,
execute a case or satisfy an obligation.

| Consumer        | Facts to establish in the project                           | Evidence needed beyond a label                              |
| --------------- | ----------------------------------------------------------- | ----------------------------------------------------------- |
| Web and service | Real application entry, effective role, API and data owner  | Actual browser journey and API/state assertions             |
| Service only    | Real protocol/event entry and downstream effect             | Correlated response, persistence or terminal consumption    |
| Dynamic client  | Actual host, bundle revision, route and bridge contract     | Host behavior, required bridge calls and affected consumers |
| iOS / Android   | Installed build, device or simulator, OS and backend target | Native test/device results and actual target behavior       |

The array allows at most 128 scenarios; each has 1–5 unique surfaces, up to 128
preconditions and obligation references, and 1–128 steps and expected effects.
Obligation IDs must exist in that task. Continuity-only tasks can declare scenarios
with `obligations: []`; no acceptance is invented. Required coverage remains a semantic
review: structural validation cannot tell whether a case or assertion is sufficient.

Adding or editing scenario meaning changes the task binding. Existing receipts then
need reconciliation. Omitting `scenarios` preserves the previous normalized agreement.
During the development preview, use the writer's reader version or a reviewed newer
one; older readers may reject this optional extension to task format 1.

## What is available and what still needs integration

[Consumer feedback](feedback.md) now retains reproducible reports and input-bound repair updates on the same task. This view shows their recorded states and original problems, including resolved reports; it does not validate their full histories or close them. Use explicit feedback inspection before continuing.

This implementation supplies a portable scenario contract and an offline view over
real local records. Existing `verify`, native tools, `evidence attach` and checkpoints
perform the authorized engineering work and retain observations.

The optional [local browser review](local-review.md) provides interactive feedback intake
and inspection, explicit [local scenario review records](local-review.md#record-a-scenario-review),
plus an opt-in [consumer-scenario editor](local-review.md#describe-consumer-scenarios)
for the same declarations and condition links. For shared review, see [team delivery](team-workflow.md).
Device testing and remote result attestation require separate integration and validation.
