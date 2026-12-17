# Candidate delivery example

[简体中文](README.zh-CN.md)

This original example tests the relationship between source files, built artifacts,
running processes and the entry a consumer actually uses. It is a test environment,
not a deployment feature or a finished candidate API in clinx.

## Run explicitly

Requires Node.js 22.16 or later; no dependency installation is needed.

```sh
clinx example copy candidate-delivery --to ./candidate-example
cd candidate-example
node demo.mjs
```

Copying the example does not run code. `demo.mjs` creates a new temporary directory,
builds two versions, starts owned loopback HTTP processes, captures seven observations,
then closes every service. It prints the retained directory and actual results.
The directory contains the source, both artifacts, raw response bytes, feedback and
the successor relationship. The reported URL is no longer live when the demo ends.

## What changes

The pending-items service initially returns an archived item. An independent consumer
check detects that defect. The example applies a fixed source repair, changes both
the page and API protocol, and builds a new artifact. It does not change the oracle
or ask a model to perform the repair.

| Observation                           | Expected relationship           | Consumer behavior                    |
| ------------------------------------- | ------------------------------- | ------------------------------------ |
| Original A is running                 | A matches                       | Fails: archived item remains visible |
| B is built; entry still serves A      | B mismatches                    | Fails                                |
| Web B with service A                  | Web matches; service mismatches | Fails: incompatible protocol         |
| Metadata claims B; web bytes remain A | Web mismatches                  | Fails                                |
| Web and service B                     | B matches                       | Passes: two pending items            |
| B service restarted                   | B matches; new instance         | Passes                               |
| Shared entry replaced with A          | B mismatches                    | Fails; B history remains intact      |

The same HTTP entry is used throughout. The observer checks actual page bytes,
loaded service files, instance identities and the routed response. A successful
build, HTTP 200, a declared version or an old successful observation does not make
the current entry match B.

This adapter supports only the loopback root entry, with no query or fragment.
Unsupported subpaths are rejected before any reads; they are never replaced by
the root page. Both checks reject missing instance identities, conflicting final
runtime metadata and responses captured for a different entry.

## Files and boundaries

- `build.mjs` creates content-addressed artifacts, records inputs and output hashes,
  checks inputs again before publishing, and preserves earlier artifacts.
- `observe.mjs` performs bounded loopback HTTP reads and retains raw responses. It
  derives version relationships; it does not decide business acceptance.
- `test/harness.mjs` owns the processes and switches routes through an in-process
  function. No deployment control is exposed through HTTP.
- `test/consumer-oracle.mjs` checks response integrity, versions and business
  behavior independently. It evaluates only the fetched example module after its
  bytes match the independently held expected artifact.
- `test/flow.mjs` binds feedback to A's observation and records B as its successor.
  These are example records, not clinx's production feedback or candidate API.

This proves local HTTP and consumer-module behavior. It does not execute a browser,
exercise mobile devices, authenticate a platform, prove remote build provenance,
or measure team efficiency. Runtime metadata comes from the owned harness. Archived
bytes and consistent hashes are not third-party attestation. Every observation keeps
business acceptance `not-evaluated`; passing the check does not resolve feedback.

The next product integration must allow an agent to register results during its
work, select the exact result from the completed report, and let the user open and
comment on it without entering build IDs or observation fields. This example alone
does not provide that workbench integration.
