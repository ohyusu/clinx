# Review one exact distribution

Use `clinx qualify` when reviewers can work locally on the same selected bytes. No database, network, installation or repository commands are involved. Use an independent review directory, separate private key storage and a clean directory of shareable evidence. Never commit private keys or real user data.

## Freeze what counts

```sh
clinx qualify catalog --json > catalog.json
```

Read `requirements`. Each of S01–S18 has a positive task, a counterexample and a neighboring behavior to preserve. G01–G14 require named roles. G08 requires separate product and QA signers. G10 requires a maintainer and a separate adopter. J01–J05 exercise handoff, recovery, learning, diagnosis and cases where the best response is to avoid a change. One complete configuration has 73 checks and 75 signatures on individual decisions. One signed batch can cover several decisions.

Save the `policy` and `plan` objects from the catalog as separate JSON files. Both are templates. Replace every empty field and null. See the six distributed `Qualification*.json` schemas. The CLI also checks identity separation, full coverage and time order.

1. Every participant generates their own Ed25519 pair locally, for example `clinx qualify keygen chair chair.pem --json > chair.public.json`. The command creates a new owner-only key and refuses to overwrite. Exchange only the public JSON. Verify the participant's identity out of band.
2. Put all authors, one independent coordinator and the inspectors in `policy.json`. Use unique IDs and keys. Each listed role belongs to exactly one inspector. Multiple roles may be assigned to a qualified individual except the two paired reviews above. Check conflicts of interest. Set `expires` to an absolute UTC time in milliseconds.
3. The independent custodian reviews the policy and runs `clinx qualify trust policy.json --json`. Provide its `trust` digest to the participants through a separate trusted channel. Set the shell variable `PIN` to that previously agreed value. Never derive it from an untrusted evidence folder during verification. Replace the pinned policy when a role or key is revoked. This offline tool cannot discover external revocations.
4. In `plan.json`, set the scope, package component ID, deadline within policy validity, and actual combinations of environment, consumer and data. The `binding` of each combination is the SHA-256 of its separately reviewed configuration record. Keep the original for independent inspection. Distribute the check IDs across the applicable combinations. Repeat checks across platforms as needed. Omitting any catalog check or silently accepting a reduced set is disallowed. The tool cannot identify a platform never declared in the plan.

Prepare an actual candidate with `clinx capture --root . --file build-input.json --json > candidate.json`. For example, an original build input could contain the following fields when the files exist.

```json
{
  "label": "reader-1",
  "summary": "Reader package for external installation",
  "configuration": "settings.json",
  "components": [
    {
      "id": "release",
      "source": ["src/reader.js"],
      "recipe": "package.json",
      "artifact": "reader.tgz"
    }
  ]
}
```

The coordinator signs the fixed plan, catalog, trust policy, candidate and selected package digest. In these Bash examples each participant sets the same public arguments on their own machine.

```bash
base=(--policy policy.json --trust "$PIN" --package reader.tgz)
clinx qualify freeze "${base[@]}" --plan plan.json --candidate candidate.json --key chair.pem --json > manifest.json
target=("${base[@]}" --manifest manifest.json)
```

## Collect direct evidence

Generate a form for an inspector ID from the policy. This example uses `verifier`.

```bash
clinx qualify form "${target[@]}" --id verifier --json > form.json
```

Complete each assigned item using the catalog criterion. Keep the frozen manifest digest. Set `observedAt` after the freeze in UTC milliseconds. Record what actually happened in `actual`. Use `pass`, `fail`, `unknown`, `timeout`, `skipped` or `takeover`. For a pass or failure attach at least one nonempty raw observation in `files` with a simple relative path under the evidence root. Use a unique primary artifact per passing decision. Additional supporting logs may be shared. Use only authorized, sanitized evidence.

A passing item requires direct observation. The catalog requests `hardware` for physical devices, `host` for real host turns or usage, and `field` for real comparisons where appropriate. `simulation` and `self-report` never count as passes. For G13 include the trial registration, independent [paired report](evaluation.md) and underlying follow-up evidence. Review the study design and statistics independently. The tool binds the files and the statement by the assigned inspector. It cannot establish that the statement is true, that the instrument recorded the right event or that the key holders are different people.

```bash
clinx qualify sign "${target[@]}" --input form.json --root evidence --key verifier.pem --json > verifier.json
```

Collect all signed reports and their referenced files. Keep every report, including failures. A report can cover part of a form. Repeating the same signed report is harmless. Two different reports for the same assignment prevent closure. Keep disputed observations and restart with a new manifest after adjudication.

## Recheck and close

Pass one `--report` per signed batch. Expand the following example to include all inspectors. Run `verify` before closure to see missing rows. It exits nonzero while blocked.

```bash
audit=("${target[@]}" --root evidence --report verifier.json --report qa.json)
clinx qualify verify "${audit[@]}" --json
clinx qualify seal "${audit[@]}" --key chair.pem --json > seal.json
clinx qualify verify "${audit[@]}" --seal seal.json --json
```

Only the coordinator can seal an exact inventory. The seal records complete accounting for all assignments. Failures, explicit unknowns and takeovers can be sealed and still block readiness. Missing rows, unexpected role assignments, changed evidence, a mismatched package, expiration or changed signatures prevent a positive result. The final check re-reads all supplied evidence and verifies the signed inventory. A modified build needs its own freeze and new observations.

`ready-for-review` requires every required signature and passing row. The final decision remains with independent reviewers. Both `releaseAuthorized` and `superiorityCertified` are always false. An offline seal cannot reveal a report withheld before sealing or a newer seal. Keep an independent receipt register, distribute the agreed manifest and final inventory digests separately, and verify that the approved scope and configuration are still current.

Limits include 16 combinations, 320 check assignments before dual reviews, up to 64 report files, 2 MiB per JSON input, 128 MiB for the package, eight files per item, 16 MiB per attachment and 256 MiB or 1,024 attachment reads per audit. Symbolic links and multiply linked evidence are refused. Work with a stable, access-controlled copy throughout.
