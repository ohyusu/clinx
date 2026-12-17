# Local performance and interruption checks

From a source checkout with the locked dependencies installed, run `npm run build` followed by `node scripts/scale.mjs`. The second command creates a fresh private temporary database and removes it on normal exit. Allow at least 200 MiB of free space. It uses synthetic work only, prints JSON to standard output, and fails on the first unexpected result. Avoid concurrent builds. Compare the reported module and script hashes before comparing runs.

## Observed on 2026-12-12

One development machine, Apple M3 Pro, 12 logical cores, 18 GiB RAM, Darwin 24.6.0 arm64, Node 24.20.0, SQLite 3.53.4, WAL and FULL synchronous mode. System load averages over 1, 5 and 15 minutes moved from 5.387 / 9.021 / 11.483 to 7.819 / 9.417 / 11.594. Other local activity was possible. The measured compiled modules stayed unchanged during the run. The surrounding package was still under development.

- Core fingerprint `946359715772498b5467cef973eda38bfd20af483623f4b474b5f12dfd180d2c` covers the compiled workspace, verification, schemas, identity, access and database modules.
- Script SHA-256 `d568d2e41d873cf3ec5bc80bd0fa3f88238dbb5686519731ff20f491f79dd734`.
- 100,000 observations across 401 work items loaded through ordinary workspace commands in 2,272.124 ms using batches. Closed database size was 113,291,264 bytes. Parent peak RSS was 268.422 MiB. The harness ran for 12.253 seconds, excluding build and cleanup. Zero unexpected errors.

Times below are milliseconds. The harness uses nearest ranks. With 40 samples the 99th percentile is the maximum.

| Operation                                            | Samples |    P50 |     P95 |     P99 |
| ---------------------------------------------------- | ------: | -----: | ------: | ------: |
| List an empty project                                |      50 |  0.071 |   0.295 |   1.104 |
| New process, open database, read one result and exit |      40 | 90.903 | 101.314 | 103.551 |
| Same result after 10 warm-up reads                   |     120 |  3.565 |   4.238 |   4.337 |
| Visit each ordinary work item once                   |     400 |  4.531 |   5.841 |  10.266 |
| Traverse all 401 work items in five pages            |     120 |  2.964 |   5.529 |   7.244 |
| Read an oversized result up to the visible limit     |      40 | 30.620 |  32.753 |  39.294 |

Each ordinary result contains two checks and 240 observations. Every read verifies item identity, route, row count and decision state. The traversal visits different items in a fixed permutation. A fresh process includes startup and teardown while the OS file cache remains available. The local hot read met the initial 200 ms P95 budget for this workload.

## What breaks and what remains safe

In the earlier measurement, one work item had 4,000 observations. The only failure came last. All 2,048 visible observations passed, yet the result reported incomplete coverage, blocked acceptance and requested further reading. Two history pages recovered all 4,000 observations and the hidden failure. Reading history alone does not make the capped result complete. Inspect the full history, address failures and collect fresh evidence in a new window.

The current check uses the same 4,000 records and reads both ends. It requires the last failure to appear as a conflict with the earlier passes and reports zero passing checks. The result stays incomplete. Beyond 4,096 observations the middle may be unread. Review the paginated history for all records. The earlier timings do not measure this change.

Two separate child processes exit abruptly at controlled points. A write interrupted after inserting the observation and receipt but before commit leaves neither behind. On a committed write whose caller loses the reply, looking up the receipt and repeating the same command produces exactly one history entry. Opening another window returns zero passing checks. These tests cover local process interruption with the database still available.

## Added cost of one optional observation

For each of 120 work items the benchmark reads a result and its history, then repeats with one extra durable note in a separate work item. Order alternates. A separate pair of identical read-only operations estimates background noise. The table reports percentiles of individual paired differences and ratios, computed before aggregation.

| Operation                             |    P50 |    P95 |    P99 |
| ------------------------------------- | -----: | -----: | -----: |
| Read only, ms                         |  3.926 |  5.103 |  5.504 |
| Read with a note, ms                  |  4.205 |  5.312 |  6.623 |
| Note construction and write alone, ms |  0.272 |  0.347 |  1.751 |
| Paired difference, ms                 |  0.239 |  1.271 |  2.474 |
| Paired difference, %                  |  6.085 | 34.169 | 59.626 |
| Identical read-only pair, %           | −0.294 | 24.606 | 27.947 |

The short operation exceeded the proposed 3% median and 5% P95 overhead limits. Even identical reads had substantial tail variation. The measurement favors keeping optional notes off the critical path. Full engineering task overhead remains unmeasured. Results exclude UI rendering, network, external tools, actual agents, cold disks, team concurrency, large attachments, data loss, power loss and disaster recovery. Recheck on a frozen release with representative work before setting service commitments.

## Second local run on the team sample core

After the verifier started computing the candidate and goal identities once per evaluation, the same local harness ran on the core used in the team sample below. It used a lower process priority (`nice -n 12`) and much busier hardware. One-minute load rose from 15.593 to 16.406. These conditions differ from the first run, so the numbers cannot isolate the impact of the change. The harness loaded 100,000 observations in 6.405 seconds, used 113,287,168 database bytes and 262.5 MiB peak parent RSS, and completed in 18.062 seconds. Truncation and interruption checks still passed with zero unexpected errors.

| Operation                       | Samples |     P50 |     P95 |     P99 |
| ------------------------------- | ------: | ------: | ------: | ------: |
| Empty list, ms                  |      50 |   0.069 |   0.421 |   1.456 |
| Fresh process, ms               |      40 | 103.231 | 207.188 | 450.435 |
| Warm result, ms                 |     120 |   2.526 |   4.684 |   5.939 |
| Different work items, ms        |     400 |   3.600 |   5.713 |   8.152 |
| All pages, ms                   |     120 |   4.822 |   9.403 |  12.508 |
| Oversized result, ms            |      40 |  25.092 |  32.138 |  35.686 |
| Note construction and write, ms |     120 |   0.482 |   1.894 |   3.395 |
| Paired difference, ms           |     120 |   0.865 |   4.465 |   9.593 |
| Paired difference, %            |     120 |  20.917 | 137.026 | 330.239 |
| Identical read-only pair, %     |     120 |  −7.014 |  88.398 | 116.812 |

## Team database workload

Use PostgreSQL 17 tools on a development machine with spare capacity. From the built source checkout choose one of the following commands.

```sh
node scripts/team-load.mjs --smoke
node scripts/team-load.mjs --medium
node scripts/team-load.mjs --million
```

Each command creates a disposable socket-only cluster in a private temporary directory. It accepts no project or database address. The script restricts PostgreSQL to 20 connections, 32 MiB shared buffers, 2 MiB work memory and no query parallelism. File synchronization and synchronous commits remain on. The three sizes are 25,000, 100,000 and 1,000,000 observations. The largest requires over 6 GiB free space before startup. The harness pauses between seed batches and checks load, time and space at batch boundaries. Its four minute budget excludes final cleanup. Stop with Ctrl+C and allow it to shut down. Avoid running at the same time as builds, other benchmarks or demanding foreground work.

Each work item has 250 observations. The service checks every item in a record or review command before inserting all slots in one statement. It verifies the affected row count in the same transaction as its receipt. Setup uses that production path, including the ordinary locks. `seed.recordMs` measures observation commands separately. A single read-only snapshot checks exactly 250 observations per work and the project total before the bursts. The ID ranges include both ends to catch unexpected IDs. `auditMs` reports this cost.

Each round submits 100 work reads and 20 feedback writes under different accounts to one project with a 12-connection pool. The smoke run uses two rounds, larger runs six. `timing` includes full workspace calls and separates pool acquisition, transaction start, locks, callback, SQL waits, commit and release. Each transaction has its own timing wrapper around the ordinary driver. Pool acquisition includes scheduling and possibly connection setup. SQL waits include decoding. The remaining callback time cannot measure CPU usage. The first round starts after setup, with a populated database and a pool that can expand. All rounds count, including the first. Percentiles are calculated separately and cannot be added.

Next, `http` measures the same pattern through the team HTTP service on loopback. It includes request construction, authentication, delivery of the entire result and JSON parsing. After each burst the 20 writers separately look up the original IDs and compare every receipt. The client and server share one event loop. The initial HTTP connections are included. The test checks the account mapping and the identities, order and content of all returned facts. It supplies only temporary synthetic identities. Ordinary HTTP requests have a 15 second deadline.

The candidate campaign reports `over-budget` and exits unsuccessfully when any P95 exceeds 800 ms for workspace reads, feedback writes, their HTTP equivalents or HTTP receipt lookups. Check `teamTiming` in `evidence.json` and the full `team.log`. A standalone workload still reports its measurements on a timing miss. These are local engineering targets. The test excludes actual team networks, rendering, external tools and user time.

After timing, twenty retries of one command must produce one effect. Twenty distinct commands starting from the same sequence must produce one winner and nineteen stale conflicts. The harness also checks isolation between identical work IDs in two projects, revocation of a reader and a verifier, and whether restoring access revives old evidence. An unexpected outcome aborts the run. This model does not establish sustained throughput, production network latency, team user experience or failover.

### Team sample on 2026-12-12

A medium run on the same hardware used PostgreSQL 17.10, Node 24.20.0 and a lower scheduling priority (`nice -n 12`). The one-minute load average went from 15.866 to 18.387. Core fingerprint `b7fa26c234f6bda47bf8c53a04d8311f1b9c40ee04fe2177486c7c37b815937f` and script SHA-256 `137884894c580bd85dbfe1e72f0c40bec8ee4a82e77aa1e718ff9f1c27ff98d1`. The initial 400 work items held 100,000 observations. Setup of the work items took 18.407 seconds with pacing. Database size was 110,696,115 bytes. Six bursts of 120 submissions produced the following timings in milliseconds.

| Operation                        | Samples |     P50 |      P95 |      P99 |
| -------------------------------- | ------: | ------: | -------: | -------: |
| Read result through commit       |     600 | 329.589 | 4089.730 | 4233.376 |
| Write feedback through commit    |     120 | 343.643 | 4089.445 | 4233.395 |
| Reach read transaction callback  |     600 | 264.443 | 3995.258 | 4176.533 |
| Reach write transaction callback |     120 | 310.582 | 4066.696 | 4197.456 |

Both P95 values exceeded the initial 800 ms budget under contention. Most of the tail was already present on reaching the transaction callback. Scheduling, pool delay and database admission all contribute, so this test alone cannot attribute the delay to a specific lock. All retry, conflict, project isolation and revocation assertions passed. No unexpected errors occurred during this run. A preceding million-size attempt timed out during cluster initialization before loading observations. Its setup failure is excluded from the medium-run latency statistics.

## Concurrency changes after the initial measurements

The earlier measurements identify historical builds. Current project administration retains an exclusive project lock. Individual work writes now share the project lock, then acquire the work and request locks in a fixed order before authentication. The workload forwards these keys and retains the concurrent retry, stale write and revocation assertions. In a follow-up with 100,000 observations on core `3f40dd26bacb5aaca4b8283bfa440dbe4c429caed63f0e210a162df40367f83f`, the P95 was 337.873 ms for 600 reads and 330.591 ms for 120 writes. Host load differed from the previous run. A separate million-observation trial detected changed files, so its timing is excluded. Use the [archive campaign](validation.md) with `--million` for a fresh result.

## Measure optional Skill reporting on a local delivery

After `npm run build`, run `node scripts/observation-cost.mjs --smoke` for four groups or `node scripts/observation-cost.mjs --full` for 40. Each excludes one warm-up group. The four arms rotate in balanced order. A and D inspect without a report. B reports a read with `--inspect`. C reports then inspects separately. The commands run in the same process. Each arm starts with a fresh project and local database, opens the work, selects and reads a Skill, runs a deterministic editor and build twice, checks the actual file over loopback HTTP and ends at delivery status. Reopening, replay and export checks are outside the timer. All arms must retain the same delivery receipts. Failed groups stay in the report and suppress the timing assessment.

Compare the arm medians and P95s separately from percent changes within pairs. Check the A/D control before using the 3% median and 5% P95 budgets. A noisy control leaves the result inconclusive. The smoke run cannot establish budget compliance. This experiment does not measure CLI startup, real models, adoption, user time or production performance.
