# Offline inspection and recovery

[中文](operations.zh-CN.md)

These commands are for the operator with access to all projects in one database. Use a trusted private machine and owner-only directories on a local POSIX filesystem. Never expose these commands as a member endpoint. Backups are plaintext and can contain work content, member token hashes, file paths, Skill bytes, approval details and saved output. Encrypt and retain them under your own access and expiry rules. Escrow encryption keys separately. Keep the reported SHA-256 through an independent trusted channel. Anyone able to replace both archive and digest can alter the data.

Personal project links, local drafts and pins live separately in `local-notes.sqlite` with the marker `.clinx-notes.id`. Work backups exclude them. Preserve needed text separately under your data handling rules. Do not transplant these files into a restored directory. Review and rebind the directories after recovery checks. Keep an incomplete local store intact for inspection. It will not reset automatically.

## Inspect and take a snapshot

Stop writers, host operations and automated jobs. Check their original effects even if their heartbeat expired. Choose a new archive directory outside the state tree. Its parent must exist. Substitute your reviewed paths and the independently saved digest.

```sh
clinx ops health --state "$STATE" --json
clinx ops backup --state "$STATE" --to "$ARCHIVE" --json
clinx ops verify --from "$ARCHIVE" --digest "$SHA256"
clinx ops audit --from "$ARCHIVE" --digest "$SHA256" --section members --json
clinx ops restore --from "$ARCHIVE" --digest "$SHA256" --to "$NEW_STATE"
clinx ops health --state "$NEW_STATE"
```

Local inspection opens each existing database read-only and checks its integrity. The four supported locations are `workspace.sqlite`, `execution/operations.sqlite`, `delivery/requests.sqlite` and `skills/library.sqlite`, all relative to the given state root. Each database gets its own snapshot. Concurrent writers can make them inconsistent with each other. Resolve pending Skill installations first. Live execution or delivery reservations block backup. Unknown or stale operations remain unresolved. No command dispatch is replayed.

The personal workspace and the delivery and execution ledgers each store a random ID both in SQLite and in a private file in the state root (`.clinx-root.id`, `.clinx-delivery.id` and `.clinx-execution.id`). Each pair is created on first use. Keep hidden files with the databases when copying a stopped workspace. Opening an incomplete or mismatched pair fails. Preserve the original files and check a known good backup before recovery. The logical backup verifies the pairs and a restore generates fresh IDs. This check cannot identify loss of both copies, a coherent rollback or a different complete workspace. Compare the latest receipts with the original hosts before resuming.

Compare `included` with the expected databases. `omittedEntries` counts other immediate entries in each managed directory. Restore reports the original exclusions in `omittedAtSource`. Inspect exclusions before relying on the archive. Back up other content separately, including retained Skill versions, installed host files, externally configured state, device enrollment keys, source trees, artifacts, observation files and host histories. Even zero exclusions cannot establish that these are available. For a separately configured Skill directory outside the standard layout use a separate database-native backup.

For a local PostgreSQL deployment use an explicit private Unix socket directory on port 5432, local authentication and a role with full read access to all Clinx tables. Replace the source flags for health and backup. Provide the absolute trusted PostgreSQL binary directory only for restore.

```sh
clinx ops health --pg-socket "$SOCKET" --database "$DB" --user "$ROLE"
clinx ops backup --pg-socket "$SOCKET" --database "$DB" --user "$ROLE" --to "$ARCHIVE"
clinx ops restore --from "$ARCHIVE" --digest "$SHA256" --to "$NEW_STATE" --pg-bin "$BIN"
```

A read-only repeatable-read transaction captures only the known public Clinx tables. Archive local operations separately. Other database objects, roles, grants and configuration are outside this logical backup. Use the same application schema. The tool checks table and column sets, record links and sequence counts. It handles up to 300,000 rows and a 128 MiB archive, subject to memory limits. For larger or continuously changing deployments use a database-native backup, transaction log retention and a tested point-in-time recovery procedure.

## Read the health report

- Coverage counts required combinations across current unarchived work. Pending checks, missing applicable facts, inconclusive results, conflicts, failures and excluded observations are separate. Check `overViewLimit` for evidence sets larger than the interactive view. The report does not grant acceptance.
- Check live and unresolved work, expired membership epochs, feedback, pending installations and omitted files. `attention` indicates a review is needed. A clean result cannot prove the absence of unrecorded effects.
- Each study uses the same `status` rules as the paired report. Severe incidents, leaks, incomparable outcomes, short follow-up windows and insufficient data require review even with full prices. The report counts `severe`, `contaminated`, `incomparable` and `incompleteObservation` separately. False completion claims, rework and adjacent regressions also trigger `attention`. Counts can overlap. Use the assigned denominator.
- Cost figures use registered study assignments, including missing and lost observations. Each study has its own currency and phase. `completeRowsSubtotalMinor` counts only fully priced rows in minor currency units. `totalMinor` is null if any are incomplete. Missing time or usage remains visible. Historical totals remain visible when `currentSigners` is false. These figures do not cover unregistered model or infrastructure spending.

The snapshot includes managed component file bytes, including expired or inactive files still held in storage. `ops audit` lists manifests under `artifacts` and retained component IDs and upload events under `files`, without file bodies. Inspection replays file receipts and checks retained bytes. A withdrawal cannot erase an earlier backup. Keep file sharing disabled during recovery. Compare later withdrawals, deliveries, goal revisions, archives, reviewer assignments and grants against independent records before restoring access. External artifacts require separate backups.

## Review before promotion

A new private directory receives a `.clinx-recovery` marker before any inserts. Restore creates the current schema locally, inserts values as data and rereads every table. A match of row counts and digests yields `verified.json`. Keep a failed or interrupted destination isolated. Inspect for a remaining database process after a crash. Resolve the cause and restore to another fresh directory. Never reuse a partial destination.

1. Check the original digest, verification record and expected database coverage. Keep the old writers offline or revoke their authority. Keep outgoing effects disabled. Use `ops audit` with sections `members`, `works`, `receipts`, `artifacts`, `files`, `observations`, `execution`, `delivery` and `skills`. Each private page defaults to 25 entries. Pass the returned `nextOffset` as `--offset` until null. The maximum `--limit` is 100.
2. Compare member epochs with the current identity authority. Reapply later revocations, rotate credentials and restore external keys from controlled storage. Compare receipt sequences with newer logs. Reconcile all outstanding effects, including operations after the snapshot, against original host and downstream records. If a side effect might have happened, keep it on hold. A missing local receipt never authorizes another dispatch.
3. Verify referenced content hashes independently. Recheck Skill ownership and actual installed bytes before any update. Confirm that no other active copy can write. Record separate approval for read access, writes and outbound effects. Keep the verification record. If checks fail, keep the system isolated.
4. For SQLite, after administrative approval move only `.clinx-recovery` to a private audit location outside the state directory. Open the new path deliberately. For PostgreSQL, the new `cluster` is stopped with TCP and default socket listeners disabled. The recovery role is `clinx_recovery`, local trust is for the isolated exercise, and database `postgres` defaults to read-only. Have the database administrator establish private authentication and restricted roles before access. After reconciliation, an authorized administrator can reset `default_transaction_read_only` for that database, retain the marker externally and deliberately switch clients. Administrators can bypass these controls. Never expose a recovery cluster with trust authentication.

## Rehearse

After building from source, run `node --test test/operations.test.mjs`. With local PostgreSQL tools available, `npm run test:ops:postgres` creates two temporary isolated clusters and stops the first before restoring. The tests cover controlled data loss, corrupt records and incomplete writes. Measure recovery time and acceptable data loss separately for your deployment.

## Carry forward Skill observation stops and deletions

An older backup can still contain deleted observations or allow collection that has since stopped. Before restoring it, obtain the latest trusted backup of the same SQLite Skill library and both independently saved digests. Use a fresh destination for each attempt.

```sh
clinx ops restore --from "$ARCHIVE" --digest "$SHA256" --to "$NEW_STATE" \
  --privacy-from "$NEWER_ARCHIVE" --privacy-digest "$NEWER_SHA256" --json
```

Both archives must include the library and share its observation key. The second capture must be strictly later, preserve the original task locks, stops and deletion receipts, and retain each original observation unchanged or account for its deletion. Inconsistencies stop the operation. Before writing any database, restore filters deleted observations and carries forward only stop flags, deletion receipts and counts. This protects against replay even for tasks created after the original backup. Newer observations, locks, files and grants are excluded. Both source archives remain unchanged.

Check `observationPrivacy` in the result and `verified.json`. With `applied`, inspect the second digest, capture time, number of old observations filtered and added stops and deletion markers. The verified table digests cover the filtered destination. Without the two extra flags, `unchecked` means later decisions may be missing. `not-included` means there was no Skill library in the original archive. Keep the destination sealed until all decisions since the last checked capture, including separate membership and Skill revocations, have been reconciled. No archive proves it is the latest. Existing backups and exports remain subject to separate access and expiry rules.
