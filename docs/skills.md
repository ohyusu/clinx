# Select a skill for one task

[中文](skills.zh-CN.md) · [Method without installation](../method/README.md)

Open either bundled SKILL.md directly. It links only to references inside its own folder. The optional CLI keeps private state at `$CLINX_HOME/skills`, defaulting to `~/.clinx/skills`. The `--state DIR` option overrides it. Use a dedicated private directory (0700 on Unix).

```sh
clinx skills list
clinx skills suggest "repair a filter regression"
clinx skills preview change1 builtin/clinx-delivery
clinx skills lock change1 builtin/clinx-delivery --confirm PREVIEW_DIGEST
clinx skills read change1 clinx-delivery
clinx skills read change1 clinx-delivery references/scenarios.md
clinx skills inspect change1
```

Replace PREVIEW_DIGEST with the exact value just reviewed. A suggestion matches declared triggers and applies project, negative phrase, expiry, withdrawal, dependency and permission checks. No match can be the right result. For scoped selection pass the same `--query TEXT`, `--project NAME` and repeated `--permit LABEL` to preview and lock. These are local selection inputs. They confer no execution authority. Reuse a task's snapshot or choose a new task revision for a different set.

For a custom location, set `STATE` to the private root containing the personal work. Delivery and operations use the root. `skills --state` points directly to the skill library. For a locked task named `change1` and a plan containing `"skillTask": "change1"`, use these paired paths.

```sh
clinx skills inspect change1 --state "$STATE/skills"
clinx deliver preview --file plan.json --state "$STATE"
```

## Bring reviewed content

```sh
clinx skills import personal offline ./reader
clinx skills import guide project ./reader
clinx skills import shared team ./reader
clinx skills import archive git ./local-clone --commit FULL_COMMIT --subdir skills/reader
clinx skills group readers shared/reader@2 --required shared/reader@2
clinx skills preview change2 +readers --project classes
clinx skills decline shared/reader@2
clinx skills allow shared/reader@2
clinx skills withdraw shared/reader@2 "retired"
```

Each import reads one skill. Use a reviewed local checkout of an external repository with the complete commit ID. Git reads committed objects only. Offline and team sources are unpacked directories supplied by the operator. Verify the publisher separately and optionally check the expected manifest hash with `--digest`. All labels and descriptions are user-provided. No periodic download or central revocation lookup occurs.

Use single-line name and description in SKILL.md front matter. Without clinx.json the version defaults to the content digest. Project sources must declare projects. Example sidecar for a skill named reader:

```json
{
  "owner": "editor",
  "version": "2",
  "projects": ["classes"],
  "triggers": ["class list"],
  "excludes": ["attendance"],
  "permissions": [],
  "dependencies": ["builtin/clinx-knowledge@1.0.0"],
  "conflicts": [],
  "examples": ["Check a filtered class list"],
  "expiresAt": "2030-01-01T00:00:00Z",
  "withdrawn": false
}
```

Pin dependencies and group members by source, name and version. A declined optional member is skipped. Missing required capabilities block selection. Withdrawal blocks further managed reads and activation, including older locks. It cannot recall exported files or interrupt a host already using them. No launch or offline execution rights are issued. Each skill allows up to 128 files, 1 MiB per file and 4 MiB total, eight path levels and safe portable names. Links, hidden entries and special files are refused. Imported code is never run.

## Install only when needed

```sh
clinx skills install change1 clinx-delivery HOST_DIRECTORY
clinx skills install change1 clinx-delivery HOST_DIRECTORY --confirm INSTALL_DIGEST
clinx skills status clinx-delivery HOST_DIRECTORY
clinx skills remove clinx-delivery HOST_DIRECTORY
```

Choose an existing host parent separate from private state on the same filesystem. Prefer one per task. Each install exposes one directory, dependencies separately. Installation and removal require their own fresh preview digest. Files are private and non-executable. Missing managed files may be repaired after review. Changes, added files, links and unclear ownership block replacement. The previous version stays in private storage. There is no automatic upgrade or overwrite of unmanaged content.

After interruption use the pending ID from status with `clinx skills recover NAME HOST_DIRECTORY ID` or `clinx skills cancel NAME HOST_DIRECTORY ID`. If files changed during recovery, preserve both versions for manual review. A directory switch can briefly leave the path absent. Pause external writers during the operation. The private SQLite journal coordinates local library processes only.

Status reads actual files. It cannot establish host visibility. The command `clinx skills observe TASK NAME DIGEST HOST read EVIDENCE_ID` records a report about one version. An adapter can supply direct observations through SkillLibrary.observe. Inspect keeps discovery, reading, reported use, aligned action and a reported comparison distinct. No benefit is inferred. Maintain shared references in clinx-knowledge and run `npm run skills:sync` before building.

## Confirm a report without a second inspection command

After checking the pinned content, replace DIGEST with the digest returned by `skills read` and choose an evidence ID for this event.

```sh
clinx skills observe change1 clinx-delivery DIGEST desk read reading1 --inspect --json
```

The report and inspection share one local transaction. A failed inspection rolls back a new record. A lost response may follow a successful commit. Retry with the same task, host, ID and payload to obtain the original `receipt` and a fresh `inspection` while the selection and collection are still available. Changed content for the same ID is rejected. Stopping collection, deletion or withdrawal can prevent a replay. Check the retained records with `export-observations`. Ordinary reads never create reports.

In the personal workbench, selection and delivery check the title and full goal detail, including exclusion terms. Delivery checks all selected versions in one fresh transaction for each preview and host dispatch. It verifies files without loading optional activity history. Open the selection panel and choose **刷新能力记录** to update counts for that version. Host visibility and reading, self-reports, action alignment and comparisons are separate. The panel omits host and evidence identifiers. Missing records leave adoption unknown. Record counts alone cannot show benefit.

## Keep only the observations you need

No automatic collection is enabled. Use short opaque task, host and evidence identifiers. Keep personal names, prompts and raw content out of them. Use a private terminal. The export prints retained observations for one locked task, their local IDs and counts. A selected skill without a remaining observation has unknown usage. The counts cover selected skills in that task only.

```sh
clinx skills export-observations change1 --json
clinx skills stop-observing change1
clinx skills forget-observations change1 ID
clinx skills forget-observations change1 ID --confirm PREVIEW_DIGEST
```

Stopping is optional and permanent for this task. It blocks new reports and adapter observations, leaving earlier records accessible. For selective deletion, replace ID with one or more exported IDs. To erase all retained observations for this task, use the literal `all` in both commands. Check the displayed selection, then supply that exact preview digest. A changed collection or stop decision requires a new preview. Deletion remains possible after withdrawal. Frozen dependencies, ownership records, original files and host installations stay intact.

The local library retains a count and keyed fingerprints to block replay of the same task, host and evidence identity, including a changed payload. A new identity cannot be recognized as a replay. Keep the complete private SQLite library together during backup and recovery. Older backups, terminal output and saved exports may retain deleted information. Keep old snapshots offline until later stops and deletions have been reconciled. Logical removal offers no guaranteed physical erasure.
