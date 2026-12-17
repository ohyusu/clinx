# Team service: use, deploy and recover

[简体中文](../zh-CN/team-service.md)

The team service gives developers and reviewers one place to share requirements,
requirement revisions, candidate references, decisions and feedback. Development,
agent sessions, execution permissions and original verification evidence remain in
their existing local environments. A team service uses a dedicated private data
directory; it does not need a developer checkout.

Each directory represents one shared workspace. Members authenticate with
independently issued credentials. The service records who held a configured member
credential; it does not establish SSO identity or verify that a label represents a
particular person.

For claims, handoffs, personal-workbench associations, candidate publication and
feedback adoption, follow [Team delivery and the personal workbench](team-workflow.md).

## Create or join a team from the product

Run `clinx open`, then use the team area to create or connect a team. Creating a
team establishes a persistent team directory and its first maintainer, stores that
credential in a private local file, and saves a verified connection. The browser
receives a single-use handoff, not the stored member secret. Team creation works
before any code workspace is configured.

A team created this way runs while its owning local clinx instance runs. After a
restart, use **Open team** to reopen its saved identity and port. If another process
already uses that address, clinx reports the conflict instead of silently moving the
team to a different service. For colleagues who need a continuously available
address, use the independent self-hosted service below.

To connect an existing service, provide its HTTPS origin and your issued member
credential. Local HTTP is accepted only for explicitly selected loopback use. The
product first authenticates and saves an exact preview, then saves that same
connection. An uncertain response can be inspected with the original request ID;
it must not become a new team or connection. Credential material is not placed in
browser drafts or connection-list responses.

## Projects, reusable resources and deliverables

A team project is a long-lived organizational boundary. Its work assignments refer
to real shared requirement IDs. Moving work uses the current revision of both
projects; archiving preserves records and history. Team source identifiers are
logical IDs, not somebody's local directory path.

Active members with a `maintainer`, `contributor` or `reviewer` role can create
resources. A current author, assigned member owner or maintainer may edit or archive
a resource while retaining a writable role; `viewer` remains read-only even when
that member authored or previously owned it. A new owner assignment must name an
active non-viewer in the same team. The immutable `createdBy` records authorship.
Resource permissions do not grant project administration or upstream service access.

Resources have four explicit types: knowledge, Skill, service entry and engineering
definition. Knowledge accepts text or an HTTP(S) reference; a Skill needs its standard
name, trigger description and instruction body; a service needs an HTTP(S) entry;
an engineering definition needs valid portable configuration JSON. Select the actual
use described in the [team delivery guide](team-workflow.md). Saving a URL does not
fetch its body, downloading a Skill does not install it, and ordinary JSON is not a
configuration action.

`projectIds` organizes applicability inside the owning space, not member visibility
or automatic task context. Current active members can browse that team's catalog.
Each saved revision remains inspectable; archiving blocks new use while existing
adopted snapshots retain their original bytes.

Catalog lists return bounded summaries without resource bodies. Follow `next` even
when a filtered page has no items; a changed directory revision requires a fresh query.
`resourceCount` counts the entire catalog, not matches for the current filter.
Read an exact resource detail for its body and use the returned full-record `digest`
for version-bound operations; do not hash a summary as if it were the stored record.

Actual files can be uploaded as immutable team attachments, up to 8 MiB each.
The stored bytes and SHA-256 identity remain available without the original
developer machine. Reading or downloading still requires current membership.
A candidate can also reference an external authoritative result; the service does
not silently copy or validate that URL.

## Find your team's work

In the team product, **My work** starts with requirements you own or have been asked
to take over when you are a maintainer or contributor. Reviewers start with
**Team to review**; this is a team queue, not a personal reviewer assignment.
Viewers see all readable requirements with a read-only explanation. **All requirements**
remains a separate entry. Read-only members and reviewers are not offered requirement
creation.

Search covers the requirement ID, title, expected outcome, acceptance criteria,
current owner and proposed next owner. Submit with **Search** or Enter. Keywords,
work view and project scope are applied before each result page is assembled, so
a match does not need to be in the first unfiltered page. Multiple words must all
match. Search does not inspect source repositories, external documents or live agent state.

The product reads bounded batches and continues across empty batches until it finds
a result or reaches the end. **Stop searching** pauses reads without changing any
work; **Continue searching** resumes from the last completed batch. A failed read
retains displayed rows and the same query for retry. Counts describe displayed
results, not a live organization-wide total.

The URL retains keywords, view and project. Returning from a requirement reads the
previously visited depth again, then restores the list position. A changed project
assignment or query invalidates its old cursor and offers a fresh search. These
lists are current reads, not a frozen snapshot of the whole workspace.

In the local **Team collaboration** page, **Connected locally** queries the exact
saved requirement associations, independently of the team's first page. An unreadable
or incomplete association is reported as a read failure rather than silently omitted.

## Continue work and review results in the product

Creating a shared requirement from a project keeps that project selected. Its
creation and initial project assignment are separate saved steps. If either
response is lost, return to the same draft to inspect the original request and
finish only the remaining step. An active contributor may initially assign their
own newly created, unassigned requirement to an active project; moving existing
work and editing project resources still require maintainer permissions.

In local work, an oversized requirement stays editable with its full text. The
title and body together must fit within 16,384 characters before submission.
A definite refusal that proves nothing was recorded releases the form for editing;
an uncertain result retains the original request for inspection.

From a local result, choose **Submit this result group**, select its linked team
requirement and declared local artifacts, then review the complete selection,
component dependencies and requirement version. One group can contain up to 16 files,
each up to 8 MiB, and retains the original candidate identity. Team members can read
the stored files without the author's local instance. An unknown upload is inspected
through its original receipt without retransmission; only unstarted files can be
continued explicitly. Publication creates one candidate after all selected files
are confirmed. See [group publication and item review](team-workflow.md).

From a team feedback event, choose the associated local work and review the exact
feedback and any confirmed association with an original result. If no result mapping
can be confirmed, save it as work feedback. **Continue handling this feedback**
opens the current work page with that saved source. Continuing is
an explicit action: a normal host turn keeps the selected work context, while
feedback on a native goal continues from the original goal's supported feedback
preparation. Saved feedback, a completed model turn and business acceptance remain
separate states.

When a shared requirement changes, use **Review and adopt team requirement** to
preview the scope and acceptance differences, then explicitly adopt them into the
existing local contract. Local edits are checked for conflicts; source bindings and
execution authority stay scoped to the task. Association metadata and adoption are
separate records. Updating a link alone does not change the local contract, and an
adopted requirement does not prove its implementation or acceptance.

## Start a local collaboration workspace

Run these administration commands from a private working directory outside the
project checkout. Keep input and credential files outside the new team data directory.

Create `team-config.json`:

```json
{
  "name": "Example collaboration workspace"
}
```

Initialize a new directory. Initialization creates storage without starting a
listener, issuing a credential or starting agent work:

```sh
clinx team init --root ./private-team --file team-config.json --json
```

Create the bootstrap administrator as `maintainer.json`:

```json
{ "id": "owner", "name": "Team maintainer", "role": "maintainer" }
```

Create `author.json`:

```json
{
  "id": "author",
  "name": "Example author",
  "role": "contributor"
}
```

Create `reviewer.json` with its own ID and role:

```json
{
  "id": "reviewer",
  "name": "Example reviewer",
  "role": "reviewer"
}
```

Issue separate credentials and start the service:

```sh
clinx team member-add --root ./private-team --file maintainer.json --to ./maintainer-credential.json --json
clinx team member-add --root ./private-team --file author.json --to ./author-credential.json --json
clinx team member-add --root ./private-team --file reviewer.json --to ./reviewer-credential.json --json
clinx team member-list --root ./private-team --json
clinx team serve --root ./private-team --port 4317 --locale en
```

Open the printed URL and connect with the `credential` value issued for that
member. An output credential file contains `{member, credential}`. With `--to`,
standard output reports the saved file and member metadata instead of the secret.
The file is created privately and exclusively; an existing file is never
overwritten. Without `--to`, the command returns the new credential once in its
result. The service stores only its SHA-256 digest.

Give each intended member their own credential through your existing secure
channel. These commands do not send invitations. A current maintainer can also
create members, change names/roles, rotate credentials and revoke access in the
team interface. The local administration commands remain available to the trusted
data-directory owner for bootstrap and recovery.

`--port 0`, also the default, selects an available loopback port. `Ctrl+C` or
`SIGTERM` closes the service and preserves its records. Use the same directory and
member credentials after a normal restart.

### Roles and revocation

All active roles can read shared requirements, events and request receipts.

| Role          | Create or revise requirements | Publish candidate references | Record decisions | Add feedback |
| ------------- | ----------------------------- | ---------------------------- | ---------------- | ------------ |
| `maintainer`  | Yes                           | Yes                          | Yes              | Yes          |
| `contributor` | Yes                           | Yes                          | No               | Yes          |
| `reviewer`    | No                            | No                           | Yes              | Yes          |
| `viewer`      | No                            | No                           | No               | No           |

Browser member administration is maintainer-only and rechecks that role under
the writer lock. It refuses to revoke or demote the last active maintainer. New
credentials are shown once; after an uncertain response, inspect the fixed member
ID before explicitly rotating its credential. Role edits use the observed version
and update time, and rotations require the current credential version. Local
administrators can also use:

```sh
clinx team member-rotate reviewer --root ./private-team --to ./reviewer-replacement.json --json
clinx team member-revoke reviewer --root ./private-team --json
```

Rotation invalidates the previous credential. Revocation rejects subsequent
authenticated requests and writes. Writes check the active member and role under
the same lock used for credential changes. A revoked member cannot be reactivated
through rotation. Historical events retain their original actor; revocation does
not erase history or cancel work on an execution host.

If a member operation reports `CREDENTIAL_OUTPUT_FAILED`, the member credential
may already have changed. Inspect `member-list`, then explicitly rotate that
member into a new private output file. Do not assume the previous credential
remains valid.

## Publish an explicit local task snapshot

`team share` connects an existing local task to a shared requirement. The `--root`
for these commands is the **developer's local clinx workspace**, not the team data
directory.

Create a local input file such as `share.json`. Replace the example request UUID
with a fresh canonical lowercase UUID for a new intended publication. Retain that
UUID and input for recovery:

```json
{
  "origin": "http://127.0.0.1:4317",
  "credentialFile": "/absolute/private/path/author-credential.json",
  "requestId": "ab196c2f-32d3-4b3d-9db9-64b10a5840de",
  "requirementId": "recover-save",
  "allowLoopback": true
}
```

HTTPS is the default transport requirement. `allowLoopback: true` explicitly permits
HTTP only for local development origins using `127.0.0.1`, `localhost` or `[::1]`.
The current team server listens on `127.0.0.1`; use its printed address. The
credential file may contain the raw 64-character credential or the `{member,
credential}` result from `member-add`. It must be a private regular file owned by
the current user. The credential file itself must not be a symbolic link; its
parent is resolved before reading.

Preview, inspect the proposed content and binding, then apply the exact preview:

```sh
clinx team share recover-save --root /absolute/path/to/project --file share.json --json
clinx team share recover-save --root /absolute/path/to/project --file share.json --apply --digest PREVIEW_DIGEST --json
clinx team share-status recover-save --root /absolute/path/to/project --file share.json --json
```

Replace `PREVIEW_DIGEST` with the digest returned by the preview. The preview reads
the explicitly selected service identity and member, and binds the destination
team UUID, member ID and credential version. Apply rechecks the preview before
sending the snapshot.

The published content consists of the task title, outcome, acceptance descriptions
from the task's obligations, and `externalRef: {workspaceId, taskId, taskDigest}`.
The external workspace ID is the local configuration name; the destination team
has its own UUID. The task digest identifies the exact local snapshot.

Empty acceptance remains empty when criteria are not yet defined. The sharing
operation does not copy source files, context materials, command definitions or
directory bindings. It does not automatically redact text: review the proposed
title, outcome and acceptance descriptions for content you intend to share.

For an update, use a new request UUID and add the current shared **aggregate**
`expectedRevision`. A `reason` may also be supplied. The original external
workspace/task binding cannot silently change; the task snapshot digest can change
through an explicit revision.

This is an explicit published snapshot. Shared edits do not automatically revise
the local task, and local edits do not automatically update the shared requirement.
Review the changed requirements before making the corresponding explicit local
revision or another publication.

The local client saves an immutable request under
`.clinx/team-shares/<task>/<requestId>/` before at most one POST. A matching service
receipt confirms that shared record. It does not confirm execution, artifact
quality or acceptance. After an uncertain result, `share-status` reads the original
request and queries its receipt; it does not POST again or read a newer local task
as a replacement. The same team and member may use a rotated credential for this
read-only recovery. Changing the destination, member or requirement is refused.

## Read team updates for a local task

After publishing, explicitly read the shared requirement and one page of member
events through the original saved request:

```sh
clinx team updates recover-save --root /absolute/path/to/project --file share.json --json
clinx team updates recover-save --root /absolute/path/to/project --file share.json --limit 20 --after NEXT_AFTER --json
```

The input uses the same `requestId`, origin and explicit credential file as the
publication. No preview digest is required. The command verifies the original
team, member, requirement and external workspace/task binding. A rotated
credential for the same member can read the saved request even if the current
local task or configuration has changed or can no longer be read.

`requirement` is the current shared content. `submitted` is the exact content and
task digest saved for that publication. `comparison.content` compares title,
outcome and acceptance descriptions; `comparison.taskDigest` separately reports
whether the shared external reference matches that saved local digest. These
comparisons do not inspect the newest local task. Each event keeps its actor,
requirement revision and any exact candidate identity; applicability and
supersession annotations describe its relationship to the current shared content.

The default page contains at most 20 newest events, in descending sequence order;
`--limit` accepts 1–50. `nextAfter` selects the next page, and `eventsPartial`
explicitly identifies a partial history. The command fetches only the selected
page, with bounded responses, rather than following every cursor. If the content
revision changes while paging, read again without `--after`. Concurrent changes
between the requirement and initial event reads are rejected instead of combining
different snapshots.

This online read changes no local or team records and starts no execution. Member
feedback and candidate decisions remain external observations until explicitly
reviewed and adopted through the local task workflow. They do not grant execution
authority or establish local acceptance. `publicationReceipt: "not-checked"`
also means that reading a matching shared requirement does not reconcile an
uncertain original submission; use `team share-status` for its exact receipt.

## Understand shared revisions and results

A requirement has two counters:

| Field             | Meaning                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `revision`        | Advances for every creation, revision, candidate, decision or feedback event; use this for write conflict detection.                        |
| `contentRevision` | Advances only when the requirement content changes; use this to identify the requirements that a candidate, decision or feedback addresses. |

Acceptance criteria may be empty while a need is still being understood. The
service does not invent criteria or automatically mark a requirement complete.

Candidate IDs are immutable. A reference records the requirement content revision,
source revision, artifact revision, HTTP(S) URL, summary, optional supplied
SHA-256 and a server-calculated reference digest. User information in URLs is
rejected. The service never fetches the URL. The reference digest binds the
submitted fields; it is not a measurement of the remote artifact.

If the content behind a URL changes, the service cannot detect that change from
the URL alone. Publish a new candidate with a new ID and explicit revisions.
Retain original observations, artifact bytes and verification receipts in their
original evidence system when those are needed to substantiate acceptance.

A candidate decision selects the exact candidate ID and digest, requirement
content revision, verdict and reason. `accepted`, `needs-work` and `inconclusive`
are member decisions. Even `accepted` with a reason is not an automatic whole-task
completion signal, including when acceptance criteria remain empty.

Requirement decisions identify a question and its explicit answer. Within the
same content revision, reusing a question ID means answering the same question;
a different question needs a different ID. A later explicit decision on the same
question or exact candidate marks the earlier decision with `supersededBy`.
The earlier event remains readable.

When content changes, old candidates and decisions remain historical.
`appliesToCurrentRequirement` reports whether an event's content revision matches
the current requirement. It does not assess whether the event is true or sufficient.
Feedback on a historical candidate keeps that candidate's original requirement
revision. History reads do not modify the original task or create a new execution.

## Self-hosting and backup

Use a dedicated operating-system account and a persistent private data directory.
Install a reviewed clinx package for that account, initialize the directory and
issue an initial maintainer credential. Keep the credential output outside the
team data directory and deliver it through your existing secure channel. The
service itself sends no invitations.

For a continuously available service, run the `team serve` command below under your
existing process supervisor with a fixed port and restart policy. In filesystem
mode, run one active writer for a data directory. The filesystem lock is local.
For shared database storage, choose the explicit PostgreSQL backend below. Agent execution continues on each developer's
local host, so the service host needs neither source checkouts nor Codex credentials.

Put your existing TLS reverse proxy in front of the loopback listener. Configure
the exact `--public-origin`, preserve Host, Authorization, Cookie and Origin, and
forward response Set-Cookie without caching authenticated responses. Permit the
8 MiB attachment request boundary and a suitable upload timeout. The service
rejects a different Host or Origin and does not trust forwarded headers to choose
either. Configuration does not provision DNS, certificates, SSO or CI runners.

Before exposing the chosen address to your team, verify it with a maintainer and
a viewer account: login, a real resource edit, a permission rejection, attachment
upload/download, logout, and rejection of a revoked credential. Also check recovery
after a normal restart. Loopback tests alone do not establish a working TLS deployment.

### Use PostgreSQL as the shared authority

The optional PostgreSQL backend keeps the original team record identities and
domain validation, including membership, requirements, decisions, catalog
transactions, contributions and artifacts. Each mutation commits under one
workspace transaction lock, including its authorization recheck and receipt.
Authenticated compound HTTP reads share a repeatable-read snapshot. Service
instances on different machines may attach to the same database authority;
they do not copy writable team data onto local disks.

Provision a dedicated PostgreSQL database with existing access-controlled,
durable storage. Install the same reviewed clinx version on the participating
hosts. Supply `CLINX_TEAM_DATABASE_URL` through your protected process
environment (for example, a PostgreSQL URL with `sslmode=verify-full`).
Do not put the URL or password in the team binding, repository, command-line
arguments or logs. TLS certificate verification is required by default;
`sslmode=disable` is accepted only on literal loopback for local tests.
Use an administrator account for explicit initialization and restore.

```sh
# WORKSPACE_UUID is one explicitly chosen new lowercase UUID.
clinx team database-init --root ./team-a --record WORKSPACE_UUID --file team.json
clinx team member-add --root ./team-a --file member.json --to ./private-member.json
# On another service host with the same database configuration:
clinx team database-attach --root ./team-b --record WORKSPACE_UUID
clinx team serve --root ./team-b --port 4317
```

The initialization input is `{"name":"Engineering team"}`. The directory
contains a private `team-postgres.json` identity binding, not a team data replica.
If binding publication fails after database initialization, inspect and attach
to the original UUID; do not allocate another workspace to retry. An existing
filesystem team cannot be initialized or attached in place. For a UUID-namespaced
file team, stop every old writer, create and verify an offline backup, then restore
into an absent workspace in the selected database:

```sh
clinx team backup-restore --root ./private-backup --to ./database-candidate --apply --digest REVIEWED_DIGEST --postgres --json
```

Reconcile member access and historical records before serving the restored
authority. Its workspace UUID is preserved but its database authority ID is new.
A wrong database or a changed binding is rejected instead of falling back to
files. Keep other writable copies stopped throughout cutover. A PostgreSQL
backup is a bounded, consistent MVCC export in the same verified backup format;
large stores still require an external database backup/recovery policy.

The initial implementation serializes writes within each workspace and stores
bounded original record bytes in relational keys. It is not a normalized
analytics database or a distributed job scheduler. Listing scans and exports
have explicit record limits. Configure database backups, availability,
monitoring, runtime role permissions and TLS outside clinx. Database operators
are trusted; this is not a signed audit log or database-level tenant security
boundary. For stronger tenant separation, use separate databases and credentials.
Browser login sessions remain instance-local: use session affinity when
balancing browser traffic, or authenticate API calls independently. The
PostgreSQL integration test runs two real local service processes against an
isolated PostgreSQL instance; production network, TLS and failover still require
deployment-specific acceptance.

### Back up and rehearse recovery

Prefer the bounded, local backup commands for UUID-namespaced teams. Stop the
service cleanly for an operational backup and keep other writers stopped during
recovery. Filesystem backup also acquires the same local write lock as participating team
writers; an active writer refuses the operation rather than publishing a mixed
snapshot. PostgreSQL backup reads a single repeatable-read snapshot.

```sh
umask 077
clinx team backup --root ./private-team --to ./private-backup --json
clinx team backup-verify --root ./private-backup --json
# Substitute the exact digest returned by verification.
clinx team backup-restore --root ./private-backup --to ./recovery-candidate --apply --digest REVIEWED_DIGEST --json
clinx team member-list --root ./recovery-candidate --json
```

The backup is a new private directory with `data/` and an immutable
`manifest.json` commit point. It captures the owning team's state, all
requirement records and segmented history, workspace requests and commit
markers, catalog index and transaction history, contribution proposals and
decisions, artifact intents, manifests and blobs. Unrelated local workspace
data, other catalog namespaces, credential output files, logs, transient
publication files and the write lock are not copied. Unknown entries within
the selected trees are refused. The backup limit is 4,096 files, 256 MiB total
and 8 MiB per file. For larger stores use your existing quiesced storage
snapshot process; do not interpret the bounded backup as a capacity guarantee.

Verification checks the exact file inventory, digests and the owning domains'
stored references. It distinguishes committed and reserved outcomes. A restore
copies only those bytes to a fresh directory and publishes the original
`team.json` after the other files are present. It never overwrites a directory,
repairs a reservation, starts a listener or deploys a service. Failed copies may
leave a private incomplete destination; do not serve it or reuse it for a retry.
Use another fresh directory after inspecting the failure. The manifest digest
is an integrity check, not a signature against malicious same-account writers.
Do not concurrently modify the backup or recovery directory.

Treat the backup as sensitive team data, including credential digests and
private shared artifact contents. It is not encrypted; store it using existing
encrypted, access-controlled backup infrastructure. There is no automatic upload,
schedule, pruning or retention. Older backups can restore older credential
and revocation state; reconcile current access, rotate credentials if necessary,
and verify before a controlled cutover. Never run two writable copies of the
same team identity. The restore is an isolated recovery candidate, not an
automatic promotion.

Newly initialized stores record `catalogNamespace: "workspace-uuid-v1"` at the top
level of `team.json`. Their team UUID identifies the projects and shared resources,
so a full backup restored to a different directory retains the same project
assignments, resource contents and revision history. A new team with the same name
has a different UUID and starts with its own catalog.

Existing stores without this marker keep their original path-derived catalog at
the same configured team path. Reading or reopening the store does not add the
marker or migrate its catalog. Upgrades and recovery of these stores must preserve
that original path. Restoring one to a different directory requires a separate,
explicit offline catalog conversion before serving it; this version provides no
converter or automatic namespace discovery. Do not add the marker manually:
changing the marker alone does not move the existing catalog.

Older binaries use a strict team-state schema and cannot open stores with this new
marker. When rolling back the application, choose a version compatible with the
stored format or restore the complete pre-change backup. Removing the marker is
not a format conversion.

For UUID-marked stores, use a new restore directory and port for the drill. For
unmarked stores, rehearse in an isolated environment that retains their configured
path. In either case, verify requirement history, resource revisions, actual
attachment hashes and a current member login before switching the normal service
to a restored store. Keep ownership and private modes
intact. Normal shutdown removes its lock; a retained lock after a crash requires
inspection of the original writer before an administrator removes it.

For teams created inside the local product, also preserve that workspace's
`.clinx/product-teams` and `.clinx/team-connections`. These include private credential
files and exact service/connection identities. Restore them at the same absolute
workspace path to retain those references. Moving to another host is an explicit
deployment and connection migration: restore the team store, establish its intended
origin, and review a new local connection with a valid credential. Do not edit
saved connection identities to bypass their integrity checks.

If an issued credential is lost, a current maintainer can explicitly rotate it,
or the data-directory owner can use the local recovery command. Rotation replaces
that member's credential; it does not erase history. Browser sessions are held in
memory, expire after eight hours, and recheck the current credential on every API
request. A service restart requires a fresh browser handoff or member login.

## HTTP boundary and API

The listener always binds `127.0.0.1`. Without a public origin, accepted Host values
are the selected port on `127.0.0.1` or `localhost`; a supplied Origin must match
that host's local HTTP origin. API requests require a current member Bearer
credential or an authenticated browser session. Cookie-authenticated writes also
require the same Origin. A CLI Bearer request may omit Origin. Cross-site API,
image and frame requests are refused; only top-level document navigation to the
public shell or a valid one-time handoff is permitted.

For an **already configured HTTPS reverse proxy**, start:

```sh
clinx team serve --root ./private-team --port 4317 --locale en --public-origin https://team.example.invalid
```

This option configures one exact HTTPS origin, without a non-root path, query,
fragment or user information. It does not install a proxy, provide a certificate
or open another network interface. Configure the proxy to preserve that public
Host and pass the member authorization and browser Origin through to the loopback
upstream. Only the configured Host and, when supplied, Origin are accepted.
`Forwarded` and `X-Forwarded-*` do not establish trust or identity.

All `/api/team/` and `/api/product/` data requests require current authentication.
Mutation permissions are checked separately for each operation. The static `/`
and `/app/*` shell contains no workspace content or member credential before
authentication. `/legacy` retains the advanced interface. Responses are not cached and
do not grant cross-origin access.

| Method and path                                                                   | Result or operation                                                                                                                                                                                       |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/team/members`                                                          | Maintainer creates fixed `{id,name,role}`; returns member and its credential once                                                                                                                         |
| `PATCH /api/team/members/:id`                                                     | Maintainer updates name/role with `expectedCredentialVersion` and `expectedUpdatedAt`                                                                                                                     |
| `POST /api/team/members/:id/rotate`                                               | Maintainer rotates with `expectedCredentialVersion`; returns the new credential once                                                                                                                      |
| `POST /api/team/members/:id/revoke`                                               | Maintainer revokes with `expectedCredentialVersion`                                                                                                                                                       |
| `POST /api/team/browser-session`                                                  | Authenticated empty JSON request returns a single-use 30-second browser handoff                                                                                                                           |
| `POST /api/team/session/logout`                                                   | Removes the current browser cookie session                                                                                                                                                                |
| `GET /api/product/catalog`                                                        | Authenticated projects, first 50 active resource summaries, `resourceCount`/`resourcesNext` and capabilities; `canManage` remains project administration, `canCreateResources` controls resource creation |
| `GET /api/product/resources?q&type&use&tag&project&status&limit&after`            | Bounded summary page `{items,next,resourceCount}`; `project=UUID` includes applicable and common resources, `project=common` selects common resources; bodies are omitted                                 |
| `GET /api/product/resources/:id`                                                  | Exact resource body, full-record `digest`, and `capabilities.canEdit` / `canExportSkill`                                                                                                                  |
| `POST /api/product/projects`, `PATCH /api/product/projects/:id`                   | Maintainer creates/edits with request identity and revision preconditions                                                                                                                                 |
| `POST /api/product/resources`, `PATCH /api/product/resources/:id`                 | Creation by active non-viewers; edits by an authorized author, assigned owner or maintainer, using request identity and revision preconditions                                                            |
| `GET /api/product/resources/:id/skill-export?revision&digest`                     | Read-only export of the exact active Skill; returns ZIP bytes as `dataBase64`, filename, resource identity, archive SHA-256 and file metadata                                                             |
| `GET /api/product/projects/:id/history`, `GET /api/product/resources/:id/history` | History page with `limit` and `beforeRevision`; returns `nextBeforeRevision`                                                                                                                              |
| `POST /api/product/assignments`                                                   | Assigns real work; moves require both project revisions                                                                                                                                                   |
| `GET /api/product/requests/:requestId`                                            | Catalog mutation receipt for the current actor                                                                                                                                                            |
| `POST /api/product/artifacts/:requestId`                                          | Authorized raw attachment upload, at most 8 MiB                                                                                                                                                           |
| `GET /api/product/artifacts/:id/content`                                          | Authenticated immutable attachment bytes                                                                                                                                                                  |
| `GET /api/team/me`                                                                | `{workspace, member}`                                                                                                                                                                                     |
| `GET /api/team/requirements?limit&cursor`                                         | `{items, nextCursor}`                                                                                                                                                                                     |
| `GET /api/team/requirements/:id`                                                  | `{requirement, events: {items, nextCursor}}`                                                                                                                                                              |
| `GET /api/team/requirements/:id/events?limit&cursor&kind&order`                   | Event page; `kind` can select candidates, decisions or other event kinds.                                                                                                                                 |
| `GET /api/team/requirements/:id/requests/:requestId`                              | The recorded receipt, or `404` when none is observed.                                                                                                                                                     |
| `POST /api/team/requirements`                                                     | `{requestId, requirement}`                                                                                                                                                                                |
| `POST /api/team/requirements/:id/revisions`                                       | `{requestId, expectedRevision, content, reason}`                                                                                                                                                          |
| `POST /api/team/requirements/:id/candidates`                                      | `{requestId, expectedRevision, candidate}`                                                                                                                                                                |
| `POST /api/team/requirements/:id/decisions`                                       | `{requestId, expectedRevision, decision}`                                                                                                                                                                 |
| `POST /api/team/requirements/:id/feedback`                                        | `{requestId, expectedRevision, feedback}`                                                                                                                                                                 |
| `GET /api/team/members`                                                           | Active or revoked member metadata; no credential material                                                                                                                                                 |
| `GET /api/team/work?limit&cursor`                                                 | Work page with responsibility and complete pending-feedback counts                                                                                                                                        |
| `GET /api/team/requirements/:id/events/:eventId`                                  | Exact event and raw event digest                                                                                                                                                                          |
| `GET /api/team/requirements/:id/responsibility`                                   | Current owner, pending handoff and exact version                                                                                                                                                          |
| `GET /api/team/requirements/:id/feedback-handling`                                | Complete bounded projection of feedback and latest handling                                                                                                                                               |
| `POST /api/team/requirements/:id/responsibility`                                  | `{requestId, expectedRevision, responsibility}`                                                                                                                                                           |
| `POST /api/team/requirements/:id/feedback-handling`                               | `{requestId, expectedRevision, handling}`                                                                                                                                                                 |

Shared requirement mutation schemas are in [schema.ts](../../src/schema.ts).
Their request UUIDs must be canonical lowercase. Actors come from authentication,
not the JSON body. Successful requirement mutation POSTs return `{receipt, replayed}`.
A receipt contains `requestId`,
`requirementId`, `operation`, `actorId`, `inputDigest`, `revision`, `eventId` and
`createdAt`.

The input digest is SHA-256 over the canonical form of
`{operation, requirementId, input}`, after schema parsing and JSON normalization.
It identifies the accepted request fields, rather than serving as a signature or
proof of a real person's identity.

Event pages default to ascending sequence. Use `order=desc` and
`kind=candidate` to select recent candidates explicitly. A cursor binds the
requirement, kind, order and first-page revision snapshot. New events do not enter
that snapshot. If requirement content changes during paging, the next page fails
with a conflict and must be reloaded. A later decision may also make an earlier
event visibly superseded. Requirement inventory pages are current ID-ordered
listings, not a frozen inventory snapshot.

## Conflicts, uncertain results and restart recovery

A mutation must use the aggregate revision actually reviewed. A stale revision
returns `409` without overwriting newer work. Two members making conflicting
decisions must read the intervening change before submitting another explicit
decision.

Request IDs are scoped to a shared requirement. At the HTTP protocol level, the
same ID, actor and parsed input returns the original receipt without another
event, including after later writes. The same ID with changed input or actor is
rejected. Authorization is checked before returning a replay.

For a lost response, preserve the original destination, member, requirement ID,
request UUID and input. Query that request's receipt. A `404` only means no receipt
was observed at that instant; it does not prove that the original request never
ran or will not finish. Do not create a new request or move an unknown execution
to another host as an automatic recovery step. The managed `team share` client
therefore uses receipt queries after an uncertain POST, even though the low-level
server protocol supports an identical retry.

Errors use `{error: {code, message}}`. Common statuses are `400` for invalid input,
`401` for an invalid or revoked credential, `403` for role or origin restrictions,
`409` for conflicts, `413` for size or capacity limits, `423` for an active writer
lock, and `503` for request capacity. A `500` requires local inspection and receipt
reconciliation; exception details and local paths are not returned over HTTP.

Requirement state, immutable events and request receipts are published in one
atomic file replacement. A completed publication can be read even if an
interrupted `writeNew` left a temporary hard-link name. Temporary names are not
treated as extra requirements.

Writers share `.clinx/write.lock` inside the team data directory. A process crash
may leave that lock. The service does not steal it based on elapsed time or an
assumed dead PID. A local administrator must inspect the lock and original writer,
confirm no writer remains, preserve the recorded state, and remove only that
confirmed stale lock before retrying. Reconcile the original request receipt
afterward. Normal restart preserves member credentials, events and receipts;
these guarantees do not claim durability against every filesystem or power-loss
failure.

A service outage pauses shared reads and writes. Existing local development and
host execution retain their own control and recovery paths. There is no automatic
offline merge, execution rescheduling or ownership transfer.

## Storage and capacity

The team data directory is an owned private real directory. New directories use
mode `0700` and records use `0600`; symlinks and unsafe permissions are rejected.
The local product may retain an existing owned `.clinx` parent with mode `0755`,
while its team and credential subtree remains private. Unrelated directories are
not adopted during team initialization.

| Boundary                                      | Current value                                                         |
| --------------------------------------------- | --------------------------------------------------------------------- |
| Configured members, including revoked members | 64                                                                    |
| Shared requirements and history length        | No former 256-record ceiling; all identities and history retained     |
| Requirement manifest or history segment       | At most 2 MiB per file                                                |
| Workspace/member state file                   | 128 KiB                                                               |
| Requirement and decision JSON request         | 1 MiB                                                                 |
| Product catalog/setup JSON request            | 64 KiB (Skill resource writes with nonempty auxiliary files: 256 KiB) |
| Resource native body                          | 48 KiB of UTF-8                                                       |
| Immutable team attachment                     | 8 MiB                                                                 |
| Event/history page                            | Default 20; range 1–50                                                |
| Concurrent requests / connections             | 16 / 64                                                               |
| Acceptance descriptions                       | 0–128, each at most 2,048 characters                                  |

Small requirement records remain readable in their original format. Growing
histories move to immutable hash-checked segments and an atomic manifest under the
same requirement ID. Interrupted publication leaves the previous committed history
readable; a saved request receipt resolves a response lost after publication.
There is no automatic history pruning. Total capacity still depends on disk space,
bounded records and the performance of the selected storage backend. PostgreSQL
requirement-head scans are bounded to 4,096 records; these are operational
boundaries, not demonstrated capacity or throughput.

The data-directory owner is trusted. Records are not encrypted or signed audit
records, and filesystem ownership is not a substitute for an external identity service.

## What verification establishes

The store, server and CLI regression tests exercise isolated synthetic members,
conflicts, credential changes, exact references, pagination, publication recovery,
restart and HTTP boundaries. Reverse-proxy tests exercise configured headers
against a loopback listener; they do not constitute a real TLS deployment.

A real team trial still needs actual members, an agreed identity-issuance process,
the chosen deployment boundary and original business evidence. Assess whether
people can resolve the same real requirement, recover uncertain writes and find
the correct historical candidate. Keep failed and incomplete cases in that
assessment. Shared receipts and member decisions alone do not establish improved
delivery quality or a statistically reliable productivity benefit.

Implementation: [store](../../src/team-store.ts),
[server](../../src/team-server.ts), [local sharing client](../../src/team-share.ts).
