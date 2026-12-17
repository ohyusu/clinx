# Task evidence attachments

[简体中文](../zh-CN/evidence.md)

Retain reviewed files from browser journeys, native tools or target observations
alongside CLI run receipts. This is an optional local archive, not a remote
verifier, human approval mechanism, signature or route to force a claim through.
An attachment preserves failures as well as successes.

`context ID` and selected `status ID` include an `evidence` index so resumption can
discover saved observations without being given their paths. It retains conflicting
assertions and original limitations; it does not select the latest pass. Discovery
reads metadata only: `integrity`, `localBinding` and `remoteState` are `not-checked`.
Use `evidence list ID --record UUID` to check the relevant archive and current local
binding before reuse. A failed observation does not disappear when local checks pass.

This index visits at most 64 directory entries, accepts metadata files up to 64 KiB
and reads up to 256 KiB of metadata. Oversized, malformed, missing and linked records
are reported individually; enumeration beyond the limit sets `truncated`. Enumeration
is not ordered by time and concurrent changes are not a snapshot. A partial index is
not a complete history or an empty set of failures. No artifacts or remote state are
read, no command is executed, and discovery never changes continuity or claim decisions.

## Record a real observation

Perform the authorized observation and review/redact its artifacts first. Put the
reviewed local files under the workspace, for example `.clinx/inbox/`, or reference
an original file in a declared task source. Exclude
`.clinx` explicitly when selecting a broad source scope. clinx does not fetch URLs
or redact files. Never fabricate a transcript to populate the archive.

This is a schema illustration, not an observation made by this documentation:

```json
{
  "obligations": ["browser-behavior"],
  "observedAt": "2026-01-01T10:00:00.000Z",
  "observer": "reviewer or tool identity",
  "method": "manual",
  "target": {
    "identity": "explicit service/environment/consumer",
    "revision": "observed artifact/config/client versions; say unknown if unresolved"
  },
  "outcome": "inconclusive",
  "summary": "Actual actions, expected behavior and observed result",
  "artifacts": [{ "path": ".clinx/inbox/journey.txt", "description": "Reviewed raw observation" }],
  "limitations": ["Missing version identity prevents current integration acceptance"]
}
```

`method` is `manual` or `tool`; neither makes the assertion trusted. `outcome` is the
observer's `pass`, `fail` or `inconclusive`, not a CLI verdict. Obligation IDs must
exist. Future timestamps, blank required fields, no artifacts, duplicate IDs and
unsupported fields are rejected. State observed revisions or explicit gaps; do not
guess a deployment version.

```sh
clinx evidence attach TASK-ID --root PROJECT --file observation.json
clinx evidence list TASK-ID --root PROJECT
clinx evidence list TASK-ID --root PROJECT --record UUID
```

`--file` is relative to the invoking shell. Each artifact accepts an optional `source`:
`{ "source": "service", "path": "reports/journey.txt", "description": "Reviewed trace" }`.
Its path is relative to that declared task source; without `source`, it is relative
to `--root`, even when JSON is elsewhere. Do not copy source-owned files into the
workspace just to attach them. Unknown or out-of-task sources, duplicate qualified
references, root escapes and symlinks are rejected. Source scope is not authority.
Artifacts must be regular files: at most 8 files, 8 MiB each, 16 MiB total, all nonempty.
For larger recordings, export a focused trace or retain a private archive reference
in the observation. Do not truncate necessary evidence and claim complete coverage.

An artifact may also declare `expectedSha256`: the lowercase 64-character SHA-256
of the exact reviewed bytes. Preview and capture reject a mismatch before creating
an archive; capture copies the same in-memory bytes that were checked. The saved
artifact retains both the expected and actual digest. Omission preserves the existing
capture behavior. The browser form already binds saving to its preview digest; it
does not provide a field for this additional caller-supplied pin.

For native tools that return temporary file references, read and validate the actual
response identity first, retain a unique private snapshot, and compute the pin from
those same bytes. A successful envelope or a filename does not identify its contents.
Do not reread a mutable path to compute a replacement pin after reviewing different
bytes. This check detects byte substitution, not a wrong identity already present in
the reviewed content, remote authenticity, freshness or business success. A mismatch
requires investigation; never silently remove or regenerate the pin to make it pass.

`attach` copies bytes into a new `.clinx/evidence/TASK-ID/UUID/` directory, hashes them
and binds the capture to current contract/design, task-related definitions and sources.
Each saved artifact retains its qualified `original` reference. Later removal or
replacement of the original does not erase the copied bytes; changes to declared
inputs can still change the local binding. Archive integrity is checked against the
copy, not by fetching the original again.
It never overwrites earlier observations or invokes project commands. Metadata is
published last; interrupted capture can leave an invalid partial record. Inspect
that specific directory; clinx does not perform automatic destructive cleanup.
Keep `.clinx/` ignored. File permissions do not replace sensitive-content review.

## Declare verification scope and test intent

Observations may include an optional `assessment` object. All four fields are required when the object is present:

```json
{
  "scope": "source-method",
  "intents": ["characterization", "defensive"],
  "substitutes": ["Local transport spy"],
  "unobserved": ["Actual receiver and native host"]
}
```

`scope` is one of `source-method`, `component`, `integration`, `browser`, `native-host`, `other`, or `unknown`. These labels describe the observer's declared execution boundary, not a ranking or attestation. A browser observation can still use simulated services; describe them in `substitutes`.

`intents` contains one or more distinct values: `characterization`, `compatibility`, `defensive`, `acceptance`, `diagnostic`, or `unknown`. Unknown must stand alone. Mixed intent applies to the record, not automatically to every assertion; inspect the attached per-case results. A characterization pass only matches described current behavior. Even an acceptance intent with a pass outcome never promotes a claim.

`substitutes` and `unobserved` each allow up to 32 nonblank entries. Empty arrays mean the author supplied an empty list; they do not establish absence of simulation or complete coverage. Omitted assessments remain absent in storage and display as not recorded, without inferring scope from filenames, JUnit, target names, or exit codes.

The capture form supports explicit selection and displays the normalized declaration in its preview. Changing any assessment field requires a new preview. Observation details, scenario and operation lists, feedback preparation, and offline delivery review retain these declarations. They do not automatically determine whether the observation satisfies a scenario's required execution level. Existing unsaved attachment drafts still do not survive navigation.

## Associate an observation with a scenario

Optional `scenario` names a currently declared task scenario. If supplied, every
obligation on the observation must belong to that scenario's mapped conditions.
Unknown scenarios and unrelated conditions are rejected before archiving. Omit the
field for an observation that cannot be attributed to a single scenario; older records
remain unassigned. Matching conditions never silently assign a scenario.

The capture form offers an optional scenario selector and preserves it in preview
and the archive. Links from the scenario-observation view select the named scenario
only when it still exists; they never copy declared target values into observed facts.
Actual target, time, observer and supporting files still require explicit input.

The scenario ID records the author's association. It is not a claim of coverage,
version equivalence or a platform run. Removing or editing the scenario does not
rewrite existing records. Inspect historical task bindings and target identities
before reusing them. Offline delivery review includes the recorded scenario ID;
feedback prepared from an observation retains it when the feedback draft has no
selected scenario, including historical IDs with the original task basis.

## Read the distinctions

| Field                      | Meaning                                         | Does not mean                          |
| -------------------------- | ----------------------------------------------- | -------------------------------------- |
| `integrity: intact`        | Saved artifacts match record hashes/lengths     | The record is authentic or correct     |
| `localBinding: matches`    | Declared local inputs match capture-time inputs | The remote target ran those inputs     |
| `localBinding: changed`    | Local input binding changed                     | Every historical observation was false |
| `localBinding: unknown`    | Current binding cannot be established           | It is safe to reuse the observation    |
| `remoteState: not-checked` | No remote version/freshness query occurred      | Remote truth is current                |

Listing rechecks bytes, isolates malformed records and retains conflicting outcomes;
it never silently selects the newest pass. Missing or edited artifacts are invalid.
Binding describes capture time, not necessarily the earlier observation time.
Remote data, configuration or consumer changes can invalidate an observation without
local changes. Hashes cannot prevent replacing both a record and its artifacts.

Each inspected entry also returns `bindingChanges`: an empty array for a match, `null`
when comparison is unavailable, or changes tagged `definition`, `task`, `source` or
`source-order`. A source change names its ID; `captured: null` means it was added and
`current: null` means it was removed. Other values are the compared digests (or ID lists
for order changes). Task changes combine the contract and referenced context; they do
not identify individual changed files. These read-only details neither rewrite the
archive nor refresh the observed target. The metadata-only index does not compute them.

Inspection compares the local input binding again after reading archived artifacts. If the
task, configuration or declared sources changed or became unreadable during inspection,
`localBinding` becomes `unknown` and `bindingChanges` is `null`; archive integrity keeps its
own result. A later snapshot cannot silently validate the earlier comparison. This bounds
one inspection; it does not lock the workspace or prove remote runtime freshness.

Listing caps artifact reads at 128 MiB and the directory at 1024 records. Entries
past the byte budget are `integrity: not-checked`, not invalid or passing; use a
saved UUID with `--record` to inspect one. Listing saved attachments does not require
valid configuration, a current contract or source access. If any is unavailable,
`localBinding` is unknown with a reason; archive identity and artifact integrity are
still checked. This does not repair the missing inputs or permit new capture.
The command never deletes archives to fit a limit.

`evidence list` exit 0 means listing completed, possibly with invalid/unknown records.
Read every relevant entry. `verify` does not use attachments: external obligations
remain unresolved and attachments do not satisfy deterministic checks. Review both
before making a delivery statement; a narrow local pass cannot hide failed integration.

If an existing authorized tool deterministically validates the target and behavior,
register its real check/result format instead. Do not synthesize passing JUnit from
a human assertion. Attachments help traceability while keeping lower trust visible.

The runnable [platform observation example](../../examples/platform-observation/README.md)
exercises business envelopes, target/build correlation, terminal states and case results
through a synthetic HTTP fixture. It connects native tests, attachments, resumption and
source drift while leaving actual platform acceptance unresolved.

## Close the delivery, not just the CLI verdict

The host agent judges the agreed outcome from actual observations and decision
sources. A CLI `unresolved` can mean it cannot interpret an external condition, not
that nobody observed the target. Do not stop available verification at that boundary;
do not ignore a real failure, missing version or pending approval either.

For example, suppose the agreed endpoint is integration verification of a reading
list, with no release. A handoff after the observations would state:

- **Input and permission rules:** Name the local assertions and selected cases;
  link the exact run receipt and native output.
- **Refresh and authorization:** Describe the browser actions on an identified
  build and identity, including the saved item and rejected action; link the
  reviewed trace and receiving result.
- **Delivery judgment:** Map both observations to the original acceptance and
  state the limits of the integration conclusion.

This is a hypothetical reporting shape, not a completed run. State the actual test
target, build, date and limitations instead of copying those conclusions. If the
browser condition is stored as `external`, explain that CLI aggregation still says
`unresolved` because attachments are not attestations. Keep that verdict intact.
Release was not requested and was not performed. If the journey instead fails or
cannot identify the build, report the integration as failed or incomplete and give
the next executable step; a newer attachment or local pass cannot close that gap.

For mandatory approval, cite the current decision from its authorized source and
check its exact object/scope and validity using the existing platform. The agent's
delivery judgment and a local attachment cannot supply that authority.

## Associate an observation with a local check operation

Optional `operation` has `kind: "check"`, a lowercase operation UUID `id`, and
`requestDigest`: SHA-256 of the canonical, schema-parsed original request. It is
a local link, not a remote idempotency key or an assertion that the operation ran.
The original request must exist in this task and match the inspected digest during
preview and capture. A missing result or receipt does not prevent recording an
inconclusive follow-up; capturing it never changes operation state or acceptance.

The browser's capture form can inspect an explicitly selected operation before
previewing. Existing observations remain unlinked unless they already declared a
link; a shared condition or a timestamp never supplies one. Historical observations
remain readable when their request changes or disappears. The execution page
separates matching links from changed-request history; it does not check artifact
integrity in its bounded metadata index. Open each observation for that inspection.
Offline delivery review retains the operation ID and request digest, without querying
the operation or remote target. Agent turns and terminal continuations are not
supported by this field.
