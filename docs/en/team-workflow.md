# Team delivery and the personal workbench

[简体中文](../zh-CN/team-workflow.md)

Team members use a shared page to agree on work, responsibility, results and decisions. Developers use the local workbench and their native AI host in their own projects. Versioned links connect the two views, so one piece of work can continue through implementation, review and improvement.

Open the product with `clinx open`. Use **Team collaboration** in the sidebar to browse shared requirements and **Manage team connections** to create or join a team. Administrators should start with [Team service](team-service.md). The earlier `clinx workbench` entry remains available for its task tools.

For a short daily path, start with the [everyday work guide](daily-work.md).

## Follow the current work

The local team page lists shared requirements and their owners, pending review and feedback. Open a requirement to read the agreed scope, results and discussion; browsing does not require a local association. Connection settings, association and publication forms open when needed.

When you are ready to continue in a local project, review the shared scope and associate an existing local requirement or create one in the chosen project scope. An up-to-date association avoids repeating that form; changed team requirements need a new scope review before sharing another result.

In the product opened with `clinx open`, search and work views query the team before pagination. **My work** uses the current member's responsibility; reviewers start with the team review queue. The local **Connected locally** view queries saved requirement associations directly. The [team search guide](team-service.md#find-your-teams-work) explains defaults, coverage and return navigation. **Open local work** opens the exact saved association. An invalid or missing explicit association remains unavailable until you choose another; it is never replaced silently. The earlier workbench's inbox still filters only its loaded range.

Retained feedback uses its original content and status as the label. **Continue this feedback** reads that exact saved adoption, then restores its existing continuation action. Closed feedback stays available as history and does not prevent sharing another candidate. Unconfirmed submissions and partial saves direct you to the original record first.

## Responsibilities

| Location                     | Responsibility                                                                                                        |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Team service                 | Delivery ownership, claims and handoffs, shared goal snapshots, candidates, feedback and member decisions             |
| Personal workbench           | Local project bindings, team context, feedback adoption, candidate publication and native execution connections       |
| Native AI host               | Investigation, planning, implementation, tools, internal agent organization and execution permissions                 |
| Existing engineering systems | Source requirements, code and merges, CI, tests, artifacts, environments, deployment and their respective permissions |

Each team data directory is one shared collaboration space. It does not need access to developer checkouts and does not take over their model accounts.

```mermaid
flowchart TB
  T["Team page"] --> S["Shared work and decisions"]
  L["Personal workbench"] <--> S
  L <--> H["Native AI host"]
  H --> E["Code, checks and project tools"]
  E --> L
  S --> R["Original requirements and knowledge"]
```

An existing issue system remains authoritative for its business goal, priority and status. Shared work can record the business source and observed version. This snapshot does not write back to that system or mark its issue complete. Local task references and business sources are separate; a handoff does not replace the original source identity.

## Connect with your own team identity

An administrator issues a separate credential to each member. In the product, open **Connections and settings → Team space → Join an existing team**, enter the service address and your own member credential, then review the returned team and member before confirming. The local workbench also supports selecting an existing private credential file.

The product stores the credential in a protected local file. The connection record retains its file reference and selected identity; browser drafts never contain the credential. Local paths are not shared with other members. Use an HTTPS service origin without a page path; same-device development can use a loopback HTTP address.

If the result is uncertain, **Check the previous operation** reads the original request. A failed join can be corrected with **Re-enter connection information**: the service first seals the original request, or returns its already saved connection, before the form accepts a new attempt. Closing the window does not discard an unconfirmed request.

`clinx workbench` permits reviewed team operations in its UI. Read-only review does not enable these writes by default. Enable the required capabilities when needed:

```sh
clinx review --allow-team-writes --allow-task-writes --allow-feedback
```

The flags independently permit team operations, local task changes and local feedback writes. Team roles still constrain remote operations, and the native host still controls execution permissions. Starting the workbench or opening its team page starts no AI work.

After an administrator rotates your credential, choose **Update member credential** on the existing team connection, enter the new credential, review the returned identity, and confirm. Only the same active member of the same team can replace that connection's credential. Its connection identity and existing requirement, project and material associations remain intact. A failed review keeps the original binding. A lost save response is reconciled through the same operation.

Revoked membership requires the administrator's decision; changing the credential cannot reactivate it. If the service is unavailable, preserve the original work and pending request. A different member's credential cannot take over the original connection or that member's past submissions.

## Take responsibility for work

The team list shows the goal, delivery owner, current candidates and feedback requiring attention. An authorized member can explicitly claim unassigned work.

To work on it in the current project:

1. Select your team connection and the exact shared work.
2. Link an existing local task, or create a task within the connected project scope.
3. Review the goal snapshot, original acceptance text, sources and local project scope.
4. Save the association, then review and explicitly adopt the team scope into the local agreement.
5. Continue the same local work and use the existing delivery preparation flow to start native work.

The link retains the team, requirement, content version and local task identity. Another member can connect using their own credential and project directories, without copying the original author's credential or local state.

Responsibility and execution are separate facts. Claiming does not start a model; releasing responsibility does not stop an old host. Describe completed results, remaining work and the known state of the original execution before handing off.

## Adopt changes into the local agreement

An association identifies which team requirement belongs to which local work. **Review and adopt requirement** separately compares the current team content with the actual local agreement. Review the outcome, scope and acceptance changes, then confirm adoption. The saved revision updates the existing local contract and obligations while retaining local source bindings, execution authority, intake and material references. Saving does not start the AI host.

Each acceptance item has a stable identity. Editing its text or moving it preserves that identity; an added or split item gets its own identity. Added or changed items require an explicit verification method and do not inherit a passed result. Legacy text-only items remain readable without rewriting old event bytes or digests. Their temporary identities are specific to the recorded content version.

Local edits to previously adopted scope or acceptance text stop automatic replacement. The preview shows the conflict and links to the local requirement for reconciliation. Unrelated local obligations and scenarios remain intact. Publishing after adoption uses the selected current adoption, so the old association snapshot does not require a second update.

The displayed adoption version describes what the current local contract retained. It does not claim the remote requirement has remained unchanged; read the latest comparison before accepting further changes.

## Hand work to another member

The current owner can offer a handoff. Responsibility transfers only when the target member explicitly accepts. The previous owner remains responsible while the offer is pending.

Useful handoff material includes:

- the goal, scope and effective decisions;
- the current candidate and exact code or artifact versions;
- checks actually performed and unverified areas;
- remaining questions, dependencies and the next step;
- required projects, environments and permissions;
- whether the previous execution is confirmed finished or remains unknown.

Continuing the same business work does not imply session or environment migration. If the previous execution is unknown, reconcile it or isolate subsequent work; an accepted handoff is not a stop confirmation.

## Publish a reviewable candidate

Open the exact local result in the work page and choose **Submit this result group**. The publication form uses the existing candidate manifest:

1. Choose the saved team association and confirm its adopted requirement version.
2. Select the declared components and the local result files to include. Inspect dependencies and any required files that have not been selected.
3. Optionally choose an exact saved check receipt. The available records are reconciled against the candidate's task and obligations; the form does not select a newer successful record automatically.
4. Review the immutable file names, sizes, content digests and summary.
5. Confirm publication. Each file is uploaded and read back separately; only a fully confirmed set can produce one shared candidate.

A result group retains one original candidate identity and digest, its component dependencies, and the exact team artifact identity and content digest of each file. Shared files are not uploaded twice merely because several components reference them. The publication selects declared delivery artifacts, not every original or build record in the local archive. The current product limits one group to 16 local files.

Every file has its own retained upload receipt. An unknown upload is inspected without retransmission. Files whose upload has not started can be continued explicitly. An uncertain final publication is reconciled through its original receipt and never becomes a second candidate. Historical single-file submissions and their pending records remain readable.

Team members can read Markdown, static HTML and PNG/JPEG/GIF/WebP images in the product and return to that exact candidate. HTML preserves readable document structure; scripts, embedded frames and remote image requests are not executed, and the original page's styling is not reproduced. PDF, Office and other unsupported formats remain available for download. A hosted application still requires its own accessible environment or authoritative link.

External references retain their source and access boundary. The team service does not fetch arbitrary result URLs or turn an uploaded file into a deployed application.

## Compare exact result groups

On a selected team candidate, choose **Compare with another version**, then explicitly
select a baseline from the other loaded versions of the same requirement. Both sides are
read again using their original candidate IDs and digests. A failed or mismatched read
stays unavailable; the comparison never substitutes the newest result.

The view compares declared component IDs and original artifact IDs. It distinguishes
added or removed entries, changed content digests, changed file metadata or component
membership, and changed component dependencies. Reordering a set does not count as a
change. Uploading the same declared file again under a different team artifact identity
or URL does not by itself change its content.

Each side retains its requirement version and full candidate identity. Old candidates
without a composition manifest support only comparison of their recorded declarations;
the view does not invent file differences. Load earlier candidates on the result page
when the desired baseline is outside the loaded range.

This is a read-only comparison of saved manifests and digests. It does not reread all
original bytes, run a build or verification, adopt a scope change, or carry acceptance
decisions from one candidate into another.

## Review individual acceptance items

The selected candidate shows its recorded technical evidence separately from each member decision. A check receipt may support, fail to support or leave an obligation unresolved. Missing, stale or inapplicable evidence does not become a pass. Team members see the submitting member's recorded evidence and its exact receipt digest, not a new execution on the team server.

An authorized reviewer explicitly records **accepted**, **needs work** or **inconclusive** for each item, with a reason. The aggregate review status comes from the full exact candidate history, rather than the visible discussion page. A partially accepted candidate still has pending items. A needs-work decision enters the same feedback handling and local continuation path.

Decisions bind the requirement content version, candidate identity and digest, and acceptance item identity. Old candidates and old whole-candidate decisions remain historical. Changing the requirement or submitting another result does not carry those decisions forward automatically.

## Bring feedback into implementation

Ordinary feedback recorded in the local work page can also prepare a continuation. The control rereads the exact saved feedback sequence and digest. Where its original native result mapping is valid, it continues that original work; otherwise it prepares sourced ordinary work. Closed, changed, active or unknown original records remain explicit blockers rather than being replaced with another result.

Feedback and discussion retain their authors and sources. The developer selects feedback to address, reviews its target version and explicitly adopts it into the local task.

The adoption binds the original event, author, content version, candidate reference and local feedback. Opening or inspecting it again does not create another report. Stale sources, damaged originals or missing candidate mappings remain visible limitations.

When exact local artifacts and native execution mappings exist, use the existing result-feedback continuation flow. Without an exact local candidate mapping, feedback can remain sourced input for ordinary work preparation. If a native candidate is mapped but its original records fail validation, or the original work is active or unknown, only handoff material is returned, without executable preparation fields. The system does not substitute another Goal or manufacture a native-session recovery relationship.

The current delivery owner or a maintainer may report feedback handling. Historical or superseded feedback may only be explicitly declined. Handling states have separate meanings:

| State     | Meaning                                                                          |
| --------- | -------------------------------------------------------------------------------- |
| Received  | The delivery owner reports receiving the feedback                                |
| Working   | The delivery owner reports addressing it                                         |
| Addressed | An exact candidate from the feedback's content version is linked as the response |
| Declined  | The reason and original report are retained                                      |

These statements do not prove that a candidate was newly built, a defect was reproduced, its fix passed checks or the business accepted the result. The linked candidate still needs the appropriate verification and review.

A team's candidate acceptance is a member decision. It grants no host permission, does not turn local checks into passes and does not merge or deploy code.

## Read business sources and use shared resources

The first source adapter reads an explicitly selected public GitHub issue. A read creates a bounded, immutable snapshot; another read compares the observed versions. Adopt a selected snapshot as local work material, or record a rejection. Adoption changes the task's actual material references and the context prepared for subsequent work. It does not replace the local delivery agreement or change the GitHub issue. Links inside the issue body do not become automatic local file reads or commands.

Opening a page reads saved state only. External access starts with the explicit read action, uses the fixed public GitHub API origin and carries no team credential or browser cookie. Private repositories, enterprise GitHub and other business systems remain references until a supported adapter and appropriate access are available.

From **Resources**, choose the local or connected-team space and filter by project, type, use, tags or lifecycle. Read the selected resource's description, version and body before choosing an action. A project filter includes that project's resources and space-wide resources; it is an applicability filter, not an access boundary or automatic task adoption. A link-only resource keeps its URL and description without fetching the remote body.

| Resource type                                   | Content and actual use                                                                                                                                                                                                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Knowledge (`knowledge`)                         | Saved text or an HTTP(S) reference. **Bring into work** saves the selected version for an explicitly chosen local work item.                                                                                                                                      |
| Skill (`skill`)                                 | A standard lowercase `skillName`, a nonempty trigger description and Markdown instructions. **Download skill package** returns a versioned ZIP containing `<skillName>/SKILL.md`; optional explicitly uploaded auxiliary files are included in the exact version. |
| Service entry (`service`)                       | An HTTP(S) entry and optional guidance. **Open service entry** opens the original system; it neither authenticates an account nor connects a callable tool.                                                                                                       |
| Engineering definition (`workspace-definition`) | Valid portable configuration JSON. **Preview engineering definition** is available only for this explicit type, never because an ordinary knowledge document happens to contain JSON.                                                                             |

Skill download is read-only, including through a saved team connection. The ZIP contains the selected resource identity, revision and digest. To make it discoverable by local Codex, an authorized user can place the extracted skill folder in the project's `.agents/skills/` or their personal `~/.agents/skills/`. Downloading or placing files there does not prove that a particular session discovered, loaded or executed the Skill. A Skill's instructions can instead be explicitly selected as method text for one work item; that does not install the Skill.

In a local workspace that permits configuration changes, **Connect to local Skill directory** previews the selected active version at `.agents/skills/<skillName>/` and requires explicit confirmation. The installer checks the exact source and before-image again, owns only its own regular files, backs up managed changes, rejects unowned or modified files and verifies the actual output. A missing managed file is a repair candidate, not evidence of synchronization. An interrupted operation retains a private, version-bound before/after journal before the first host-tree write. **Manage local Skills** in the resource library reads actual output, shows missing or conflicting files, and offers an explicit preview to remove managed files, roll back an interrupted operation, or finalize only an exact already-completed output. Removal and local recovery do not require the original team connection or an active resource. Unknown bytes, changed operation records and new unowned content block mutation. Unowned empty directories are retained unless they are ancestors of the reviewed managed file paths. If a process died while holding the workspace lock, inspect its identity and release only a confirmed stale lock before applying recovery. Local history and backups retain the original bytes; removal is not secure erasure. It does not change the personal global Skill directory, prove host discovery or load a Skill into a running session. The resource's task-adoption history is unchanged. Auxiliary files are bounded (64 files, 64 KiB each, 96 KiB total), portable regular files; they are not an arbitrary archive import or an authorization to run scripts. Historical task snapshots retain their exact bytes.

For knowledge adoption, `defaultUse` is only the resource's suggested use. At preview, select `reference` (reference material), `requirement` (original requirement material) or `method` (selected working-method text). Original requirement material does not automatically become a delivery agreement or acceptance condition. Method text does not install a Skill or invoke a tool. Do not treat a saved URL as an already-read original document.

A confirmed adoption changes the task's actual material references and subsequent prepared context. Later public edits do not replace the selected bytes. **Do not adopt this version** records a rejection while preserving existing task material. **Stop using for this work** previews and removes only the exact adopted snapshot from this task; its saved original and decision history remain readable. Archiving prevents new resource capture, adoption and catalog Skill downloads while preserving previously adopted versions. Source, version, adoption and prepared context remain distinct facts; none proves the model understood the material.

An engineering definition follows the separate configuration preview/apply flow. Bind this machine's paths, inspect the complete difference and explicitly confirm the whole replacement. Applying it does not run commands, install a Skill, copy credentials or create missing local checkouts.

Local Skill management uses `GET /api/product/materials/skill-projection/managed`, and explicit `POST` preview/apply endpoints under `/api/product/materials/skill-projection/manage-preview` and `manage-apply`. Supply `{name, action}` (`remove`, `rollback` or `finalize`); apply also requires the exact `previewDigest`. This is a local workspace capability, not an endpoint for remote team services. A lost response is resolved by rereading the local manager and inspecting the durable operation, not by replaying a write.

For product HTTP callers, the material protocol requires the selected use:

- `POST /api/product/materials/:snapshotId/preview` takes `{taskId, useAs}`; add `decision: "remove"` when previewing removal.
- `POST /api/product/materials/:snapshotId/decisions` takes `{id, taskId, decision, useAs, reason}`. `decision` is `adopt`, `reject` or `remove`; `adopt` and `remove` also require the exact `expectedPreviewDigest` from that preview.
- Retain the original ID, complete body and snapshot identity before sending. Inspect `GET /api/product/materials/decisions/:id` after an uncertain response instead of creating a new operation. A missing receipt alone does not prove that the original request never ran.

## Use from the local host or CLI

The browser manages request identities and preview digests. A native agent can use the existing bridge commands below with structured input prepared from the request and exact saved records. Product scope adoption and grouped-file publication retain their product HTTP interfaces. Resource search, capture, adoption and local Skill lifecycle also have native CLI entry points using the same domain logic.

| Need                                       | Command                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Save an authenticated connection           | `team connect --file PATH`                                                                     |
| Inspect local connections and associations | `team connections`, `team links [TASK]`                                                        |
| Read current shared work                   | `team work CONNECTION`                                                                         |
| Associate a local task                     | `team link --file PATH`                                                                        |
| Publish an exact candidate                 | `team candidate --file PATH`                                                                   |
| Adopt an exact feedback event              | `team adopt-feedback --file PATH`                                                              |
| Claim, hand off or report handling         | `team act --file PATH`                                                                         |
| Inspect an uncertain original operation    | `team candidate-status REQUEST`, `team action-status REQUEST`, `team feedback-status ADOPTION` |

The five file-based bridge commands default to preview. Apply unchanged input with `--apply --digest REVIEWED_DIGEST`; use `--json` for machine output and `--help` for exact input fields. A confirmed remote operation returns exit 0, rejected 1 and unknown 2; an incomplete local adoption also returns 2. Input or operational failure returns 3. These codes do not indicate business acceptance. After uncertainty, inspect the retained original instead of creating a replacement request.

### Resources and local Skills from a native agent

Use `resource search [TEXT] --type skill` for local discovery; add `--connection ID` for a selected saved team. `resource show ID` reads its exact current revision and digest. `resource capture --file PATH --apply` saves that version as a private snapshot. `resource adopt --file PATH` previews the task-material change; apply with the reviewed digest. `resource decision ID` inspects the original receipt. `resource project --file PATH` separately previews native Skill files, and `skill managed` plus `skill manage NAME --action remove|rollback|finalize` expose local removal and recovery. The same explicit digest gate protects writes. Use `--help` for the precise input models; no Workbench server is required. Discovery, task adoption, local projection, host discovery and actual invocation remain separate facts.

For already adopted material, `resource snapshot ID --digest HASH --task TASK --json` reads the saved snapshot identified by the task reference, not the current catalog. Use the reference's `material.snapshotId` and `material.contentDigest`, and add `--attachment PATH` for an exact package-relative auxiliary file. With the task selector, the current adoption and context exclusions are checked before reading. This works offline even after archival; it does not install the material. The local Skill manager can explicitly check a verified Skill against an already connected Codex host, or use `skill discover NAME --codex-socket PATH`. The bounded native `skills/list` observation refreshes the selected workspace and compares its exact entry and full local image before and after. Disabled, missing, conflicting and uncertain native metadata remain distinct. A native enabled discovery is not a session load, actual invocation or authority; no model turn is started.

For explicit native use in Workbench, choose **Advanced work mode → Select Skills and review a native turn** on the ordinary task work page. Read the task-adopted Skills, select up to eight methods (none is selected by default), choose the native session, and review before sending. The exact saved snapshot must match the whole managed local Skill image; a newer catalog revision does not replace it. The provider must still be active and accessible for a new explicit invocation; archived historical snapshots remain readable offline. Excluded files or ownership metadata, changed bytes, duplicate names, disabled or ambiguous native entries, and changed task or endpoint identity prevent dispatch. The native request contains the selected name and exact path, and the local operation retains the reviewed binding. This is not proof that a model understood or followed the Skill, not a new tool permission, and not a sandbox against other same-account writers. Continuous Goal delivery, delegated work and specialized proposal or investigation turns do not automatically inherit or accept these explicit inputs. See [local review](local-review.md).

### Adopted resources in continuous native Goal delivery

A continuous Goal uses the task's explicitly adopted, non-excluded resource versions as fixed context. It does not inherit the ordinary turn's typed Skill inputs: the native goal/set protocol accepts an objective, not a list of Skills. Preparation checks the exact saved snapshot, its original document and auxiliary bytes, and binds a bounded resource manifest digest to the delivery. The original native handoff retains that digest, exact snapshot and resource identities, selected roles, paths and attachment manifests. Read through the task-bound `resource snapshot` command; do not replace a historical version with the current catalog.

New delivery consent, native preparation/dispatch and new explicit positive replies or steering recheck the same binding. Method references require an active accessible original provider, even when the selected version is historical. Adopted requirement/reference material remains historical context when archived; excluded material is omitted, and inconsistent or missing selected bytes block preparation. A refused approval or explicit stop is not conditioned on the resource remaining available. The resource check allows at most 64 references and 2 MiB of validated snapshot data per preparation. Existing native delivery records without an exact resource binding cannot silently acquire one during a new explicit continuation; prepare a new delivery if needed.

This is fixed-text context, not Skill loading, tool authorization, a filesystem sandbox or a per-turn interception mechanism. Once a Goal is submitted, the native host controls its autonomous turns. An independent catalog update or provider revocation does not guarantee that an already dispatched or disconnected Goal stops immediately; use the existing explicit stop/control flow. No model behavior or business acceptance is inferred from a matching handoff.

### Import a maintained Skill from Git

In the writable local resource library, choose **Import Skill from Git**. Select an absolute path to an existing regular checkout, the full 40- or 64-character commit ID, and a portable repository-relative Skill directory (or `.` for a repository that is itself a Skill). The source URL is optional human attribution, not a fetch target. CLI callers can use `resource import-git --file PATH` with:

```json
{
  "requestId": "12345678-1234-4234-8234-123456789abc",
  "repository": "/absolute/path/to/checkout",
  "commit": "0123456789abcdef0123456789abcdef01234567",
  "path": "skills/example-skill",
  "title": "Example Skill"
}
```

Review the exact header, instruction body, complete file manifest, auxiliary files, licenses and distribution rights, then apply the unchanged input with `--apply --digest REVIEWED_DIGEST`. This reads and hashes committed Git objects in a temporary isolated object view. Dirty files, branch movement, replace refs and source repository configuration do not supply package bytes. No fetch, checkout, Git hooks, source script, external service or model runs. The checkout's absolute location is not stored as resource provenance. The commit and tree IDs identify the observed local objects; they are not proof of authorship, signatures, upstream authenticity or licensing rights.

The original UTF-8 `SKILL.md` header/body and regular auxiliary file bytes are retained, including ordinary name, description, license, compatibility and string metadata. Unknown or permission-bearing frontmatter (including `allowed-tools`), custom YAML tags/aliases, malformed entries, unsupported paths, symlinks, submodules, LFS pointers, missing objects or references, and out-of-budget packages are rejected rather than partially copied. The source entry is limited to 64 KiB (header 8 KiB, instructions 48 KiB); at most 64 auxiliary files, each 64 KiB and 96 KiB total. Git executable modes are recorded for review, not granted on download or local projection. Linked worktrees, bare or alternate object databases and automatic remote synchronization are not supported by this local import.

An imported Skill's package fields are source-owned: edit its catalog title, maintainer, tags and scope normally; change its package bytes only by reviewing a new commit from the resource's **Update Git Skill version** action. CLI update adds `"target": {"resourceId": "...", "expectedRevision": 1, "expectedDigest": "..."}` to the selection. The package name and source-relative directory must remain the same. A successful update creates a new catalog version without changing installed files or earlier task snapshots. Each Git import uses the existing catalog request transaction. After a lost response, inspect `resource request ID` or **Check save result**; a reserved original request can be explicitly retried unchanged, never replaced with an unrelated request. The local HTTP endpoints are `POST /api/product/resources/git-import/preview` and `apply` (apply adds `previewDigest`), available only to the writable local workspace, not remote team clients.

### Reusable capability collections

Create a **capability collection** in the same local or team resource library. It references at most 16 distinct existing knowledge, Skill or service resources, each with a reviewed intended use; it does not copy content. A service can only be a reference. Nested collections and workspace definitions are excluded: configuration replacement is a separate action. Collection metadata, membership, versions, ownership and archival use the existing resource catalog. Project scope is organization, not access authority.

In a writable local Workbench (including a connected team library), open the collection, choose only the members needed, and select the target work. The collection revision and exact member revisions/digests are reviewed together. The preview is read-only, with the selected body, auxiliary file manifest and any replaced references. No member is preselected. Confirm once to save the fixed snapshots and adopt them through one task-contract revision. This does not install, discover or execute Skills, open services, modify acceptance obligations, or authorize tools. A member change, archive, connection change, task drift or context exclusion stops the adoption. Unavailable members remain visible and cannot be selected.

For native callers, `resource collection --file PATH` reads a selection `{connectionId,collectionId,expectedRevision,expectedDigest}` (null connection for local). Build an explicit adoption input:

```json
{
  "id": "12345678-1234-4234-8234-123456789abc",
  "taskId": "change",
  "selection": {
    "connectionId": null,
    "collectionId": "12345678-1234-4234-8234-123456789abd",
    "expectedRevision": 1,
    "expectedDigest": "REVIEWED_COLLECTION_SHA256"
  },
  "members": [
    {
      "snapshotId": "12345678-1234-4234-8234-123456789abe",
      "resourceId": "12345678-1234-4234-8234-123456789abf",
      "expectedRevision": 2,
      "expectedDigest": "REVIEWED_MEMBER_SHA256",
      "useAs": "method"
    }
  ],
  "reason": "Use the reviewed method for this work."
}
```

Replace the digest placeholders with the actual 64-character SHA-256 values. Run `resource collection-use --file PATH`, then apply only the unchanged selection with its actual returned `--digest` and `--apply`. A retained operation may contain some successfully saved snapshots if a capture failed; these are not adopted until the task revision is committed. Inspect the original `resource collection-status ID` after an unknown response. An exact retry may finish a matching original operation. If the current contract no longer matches the reserved before/after images, preserve the journal and inspect history instead of replaying. Task material history shows saved and unconfirmed collection operations. Existing adopted snapshots survive member or collection updates and loss of the original connection. The local participating-writer lock and exact checks do not provide a distributed transaction against an independently changing remote catalog or an external same-account writer.

### Learn from an exact adopted resource

In a local work's adopted materials, select **Review resource use**. Explicitly report used, not used, or unknown; a reported assessment of helpfulness or a problem requires reported use. Enter the actual situation and optionally a reusable improvement suggestion. The fixed snapshot, resource version/digest, task agreement and context policy are checked at preparation and saving. An optional exact local verification receipt contributes recorded check metadata only, with artifact integrity and applicability explicitly not checked. Neither adoption, discovery, a passing check nor a reported assessment proves actual native Skill invocation, causal impact or productivity gain.

The original private review stays in the adopting workspace under `.clinx/product-materials/resource-reviews`. It is not uploaded and does not change the task, resource, Skill installation or verification result. The original ID, preview digest and local receipt support exact retry or read after response loss. Historical reviews remain readable when the resource changes or adoption stops. The browser temporarily retains explicitly submitted input for recovery until the receipt is confirmed. Do not include secrets or unrelated private content. Records are retained locally; there is no automatic retention/deletion policy or anonymous telemetry.

For an active, manually maintained local knowledge resource or Skill, the owner can explicitly review an improvement against the original historical body and current catalog version. Only the reviewed replacement body is saved as the next resource revision through the existing catalog transaction; other fields and attachments are preserved. The private review and task data are not automatically copied into the resource. Git-sourced packages remain under their original source workflow; connected team resources use the reviewed contribution workflow below. No automatic publication, adoption or execution occurs.

Native callers can inspect receipts with `resource review-evidence TASK`, then preview `resource review --file PATH` using `{id,taskId,snapshotId,contentDigest,reportedUse,assessment,note,improvement?,evidence?:{runId,receiptDigest}}`. Values are `used|not-used|unknown` and `helpful|needs-improvement|unknown`; apply only with the actual returned digest. Inspect the original record via `resource review-show ID --task TASK` or `resource reviews TASK`. Improvement uses `resource improve --file PATH` with `{requestId,taskId,reviewId,reviewDigest,resourceId,expectedRevision,expectedDigest,content}`. Apply the unchanged reviewed input; recover using `resource request ID`. A separate later task must explicitly adopt the new version and independently evaluate the result. Reported use and local checks alone do not establish an improvement experiment.

### Contribute a reviewed improvement to the original team

A private resource retrospective with an improvement suggestion can lead to an explicit team contribution. Open **Submit team improvement proposal** from the connected-team resource review. Read the current resource, compare the historical adopted body, and write a separate shareable summary and replacement body. Preview identifies the exact team, member, resource revision and digest. Only the selected contribution payload is sent, not the task, review note, saved snapshot ID, receipts, local paths or connection metadata. Review the candidate itself for secrets and distribution rights; there is no general-purpose secret detector. The selected credential cannot appear in the outbound payload.

Native callers use `resource contribute --file PATH` with `{taskId,reviewId,reviewDigest,contribution:{id,resourceId,expectedRevision,expectedDigest,summary,content}}`. Apply only the unchanged preview with its digest. The original connection and member credential version must still match. The local reservation under `.clinx/product-materials/team-contributions` is private; a saved team proposal is not a resource publication. After an unknown response, inspect `resource contribution-status ID` or the original local submission history. An unreachable or revoked connection cannot establish an absent remote proposal.

In the original team's resource page, open **Team improvement proposals**. Active authenticated members can inspect explicitly shared proposals. Only the original resource author, assigned maintainer or team maintainer with edit authority can accept or reject. Accepting the exact current base creates one resource version using the existing catalog transaction; a stale base must not be silently rebased. Rejection retains the original decision and shared reason. An interrupted acceptance is reserved, not accepted; reinspection and an exact retry recover the original transaction. A rejected proposal cannot be accepted, and an accepted proposal cannot be rejected. Earlier local task snapshots and installed files remain unchanged.

The team HTTP endpoints are under `/api/product/resources/RESOURCE_ID/contributions` (GET list, POST explicit contribution); append `/PROPOSAL_ID` for exact read and `/decision` for an explicit POST decision with the original proposal digest. The local Workbench offers preview, apply and exact status. The list is bounded; older IDs remain directly readable. Contributions currently support manually maintained knowledge and Skills, not Git-source packages, workspace definitions or nested collection changes. This does not imply measured effectiveness, distributed production storage, automatic learning publication or access to a real model.

### Optional native Skill read observations

An ordinary manually reviewed native turn with explicitly selected Skills may opt in to **Keep optional local read-classification counts for this turn**. This is off by default, reset when the selection or turn changes, and included in the reviewed request (`observeSkillReads: true`). It is not inherited by subsequent work or continuous Goals. The observer does not start a tool or model, open a file, inspect arbitrary host paths, or collect raw conversation.

While observing the selected native connection, count only unique completed command items for the exact thread and turn, with an agent-origin classification, exit code zero and exactly one host-reported read action whose lexical path matches a selected Skill entry. No shell command parsing or following symlinks. Other paths, auxiliary files, automatic Skill injection, alternative tool mechanisms, unobserved events and failed commands do not establish a matching observation. At most 256 command item identities are deduplicated in memory; truncation, conflicting observations or uncertain/failed/interrupted terminal results are partial. A zero count means no matching event was retained, not that a Skill was unused. The native command classification is best-effort, not verification of actual file bytes, model invocation, compliance or causal benefit.

The optional private sidecar `skill-read-observation.json` resides with the original host operation under `.clinx/browser-host-operations/TASK/ID`. It contains exact selected resource/snapshot/version/image identities, request/result and turn binding, a timestamp, counts and coverage. No raw command, output, item identity or host path is added to the sidecar. This local checksum detects inconsistent records, not malicious changes by a same-account writer. It does not replace or erase the normal native history or original work/output archives. No automatic upload, cross-task analytics, retention timer or global telemetry is provided.

After a turn settles, read the optional observation from its work page or `resource observation ID --task TASK`. Explicitly confirm deletion in Workbench, or use `resource observation-remove ID --task TASK --apply --digest HASH` with the exact observed byte digest. A malformed bounded private record can also be removed using its displayed digest without revealing its contents. Changed bytes require a fresh read. Deletion removes only this optional local sidecar; the original operation, output, task, source and native history remain intact. It is not a secure erase of backups or native logs. Missing/removed/disabled observations never prove nonuse, and exact retries do not regenerate them.

## Observe and recover

Scope adoption distinguishes a reserved request from a committed local agreement. Read the original status after a lost reply. If a reserved adoption remains unfinished, an explicit termination checks the original request and archive under the write lock; a late writer must respect that termination. Already committed agreements remain intact. A missing record alone is not proof that a request did not run.

If an exact read confirms a retained local association or feedback adoption is only partially saved, use **Finish saving the original local record**. This explicit action completes the same local identity and reviewed binding. It neither sends a remote mutation nor invents a replacement request; changed local scope can still prevent completion.

Team operations save an exact request identity before sending. If the result is unclear, inspect the original receipt; refreshing does not create another submission. A missing receipt does not establish that the request never executed.

After restarting the local service, use the original workspace, connection and task to read retained records. Credential rotation still requires the same team and member. A different connection or requirement cannot substitute for an earlier request.

When the shared service is offline, team reads and writes are unavailable. Local projects and native execution retain their own state. On reconnection, inspect changed requirement content, responsibility and decisions before continuing collaboration. There is no automatic offline merge, timeout takeover or execution reassignment.

## Methods, checks and process

Project methods can live in repositories, AGENTS.md, Skills or existing knowledge systems. Team agreements describe scope, maintainers, required checks and human decisions. The host organizes internal agents.

Cross-repository work coordinates through shared contracts, dependency artifacts and integration checks. Build, regression, release approval and deployment remain in their existing systems. The team service provides neither a fixed role DAG nor a second agent scheduler.

## What completion means

Inspect these facts separately:

- whether native execution is confirmed finished;
- which candidate exists and which checks actually ran against it;
- whether the evidence still applies to current code, requirements and environment;
- which authorized member decided what about which candidate;
- whether merge, deployment and business observations satisfy this work's agreement.

Continuous unattended work requires an available host, project environment and appropriate permissions. An online workbench does not guarantee model or environment availability, and the team service does not provide hosted execution infrastructure. Real team identity, production deployment and actual AI delivery effectiveness require separate validation; see the [evaluation protocol](evaluation.md).
