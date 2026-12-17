# Android offline and reconnect checks

[中文](device.zh-CN.md)

Only select a disposable test device, synthetic account and authorized dataset. The adapter uses a trusted Android Debug Bridge executable against the local server on port 5037 with one explicit serial. It starts the installed instrumentation in Android user 0. The project test can change application or device state. No installation, discovery of connected devices, uninstall or setting reset is requested by Clinx. A local timeout or cancellation cannot guarantee the remote test stopped. Check the device before starting another operation.

Use an automated device check on an active work revision and candidate. Set its combination consumer to `android:emulator` or `android:hardware`. The environment and data fields must match the plan route and dataset. Use one readable base APK for the selected component and another pinned test APK. Split packages are unsupported.

```sh
clinx device preview --file device.json --json
clinx device run --file device.json --approve "$DIGEST"
clinx device status --work example --id phone-1
```

Supply the reviewed digest from preview. Use `--state` for the private state directory. The plan fields are listed below.

| Field                                      | Value                                                                                             |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| id, work, expected, rev, candidate, window | New operation ID, work ID, event sequence, goal revision, candidate digest and observation window |
| combination, check, component              | Declared combination ID, automated device check ID and application component ID                   |
| serial, kind, adb                          | Exact test device serial, emulator or hardware, absolute executable path                          |
| app, testApp, runner, testClass            | Separate package names and fully qualified instrumentation runner and test class                  |
| testApk, dataset, route, expectedState     | Test APK SHA-256, data and route IDs and expected final state SHA-256                             |
| timeoutMs                                  | Optional 5,000–300,000 ms, default 90,000                                                         |
| enrolled                                   | Required signed inventory for hardware                                                            |

Use one test. The runner receives `clinxRun` (fresh UUID) and `clinxCheck`. It must emit exactly one `clinxTrace` key in an instrumentation status or result bundle. Encode UTF-8 JSON in canonical base64, at most 32 KiB decoded. Emit `run`, `check`, `component`, `dataset`, `route`, `loaded` (arrays of component ID and observed artifact SHA-256 using fields `id`, `artifact`), `events`, `applied` and `finalState`. Measure the actual runtime, configuration and data. Do not echo expected answers. Each event has a `name`, one shared `operation` and monotonic `elapsedMs`. Require offline, queued, background, foreground, reconnected and settled in that order. The observed effect count must equal one and the state digest must match. The project test owns the state encoding and lifecycle observations. These are bounded project observations, without independent proof of the backend ledger or general physical-device coverage.

For hardware, an operator independently reviews the device and provisions an Ed25519 public key at `android-inventory.pub` in the private state directory. Set `enrolled.identity` to the object with `platform` android, `kind` hardware, `serialHash` and `fingerprintHash` as SHA-256 of the UTF-8 serial and trimmed Android build fingerprint, and `expiresAt` in Unix milliseconds. Set `enrolled.signature` to standard base64 of its Ed25519 signature over sorted-key compact UTF-8 JSON. Sign outside Clinx. Enrollment expires and conflicting emulator indicators block the test. Operator inventory is a trust assumption. It does not provide cryptographic proof of physical hardware.

Before and after the test, the adapter compares device serial, image, boot identity, installed app and test APK bytes, and instrumentation binding. Unknown or incomplete observations cannot pass. The original execution retains a local normalized trace and raw report digest. Its observation goes to the exact authorized work version, separately from acceptance. Before dispatch the verifier reserves the work window. A failed preflight records an inconclusive observation. An interrupted or lost instrumentation result leaves the work pending and holds the local execution resources. Check `device status` and `show` on interruption. Inspect the original runner, device and backend effects. Only once confirmed stopped, release any unknown local reservation using [execution release](execution.md) and resolve the outstanding work operation with a `reconcile` command and a documented reason. This opens a fresh observation window. Repeating the original approved request when still applicable reuses its execution. Use a new operation after any target change. Automated adapter tests use a protocol double. Physical-device qualification requires an independent lab run.

The instrumentation output must contain exactly the two status codes 1 and 0 followed by a final code of -1. Attach the single trace to an existing result without emitting an extra status message. For multiple components, the trace must report every actual component ID and artifact digest exactly once. A passing on-device action with incomplete or mismatched component identity is excluded. `device run` exits unsuccessfully when the process, receipt, observation or current check is incomplete or the observation is inapplicable. Inspect `applicable` and use `clinx show` for other required checks and decisions.
