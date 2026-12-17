# Verification and scope

[简体中文](validation.zh-CN.md) · [Independent review](qualification.md) · [Measurements](performance.md)

## Build and run

Use a clean trusted source checkout and Node 24.20 or later. Install Chromium with `node_modules/.bin/playwright-core install chromium` after `npm ci` or provide a trusted local executable through `CLINX_BROWSER_EXECUTABLE`. Set that variable explicitly for outcomes. Use JDK 17, Maven and PostgreSQL 17 client and server tools on PATH. Use `CLINX_MAVEN_OFFLINE=1` only with a populated Maven cache. None of these commands needs a running database.

```sh
npm ci
npm run check
npm run test:package
npm run test:browser
npm run test:maven
npm run test:outcomes
npm run test:postgres
npm run test:ops:postgres
```

The default check includes TypeScript, generated schemas, test files, dependency versions and local links. It checks the two portable Skills against their shared references. Change the knowledge references first and use `npm run skills:sync`. For guides, check procedures in both languages against the implementation and only then run `node scripts/hygiene.mjs --record-reviewed-guides`. Hashes detect drift. They cannot evaluate meaning.

The browser journey submits work, feedback and individual decisions, follows an outdated version link and tests handover with separate accounts. Java checks use two modules and a browser. The test switches the actual service and breaks the client or library independently. The booking scenario starts local processes and uses persistent data. PostgreSQL tests create disposable clusters on local sockets. The recovery test uses separate source and target clusters. Use only machines where those operations are authorized.

## Check one archive

Choose a new private output directory outside the checkout. Set `NEW_EXTERNAL_DIRECTORY` to that absolute path. Review both executable paths and the host tests before enabling native applications. Run this example with both trusted programs installed and the matching Chromium downloaded. Use your own approved Chromium path if needed.

```sh
export CLINX_TEST_CODEX="$(command -v codex)"
export CLINX_TEST_CLAUDE="$(command -v claude)"
export CLINX_BROWSER_EXECUTABLE="$(node -p "require('playwright-core').chromium.executablePath()")"
export CLINX_TEST_DELIVERY_BROWSER="$CLINX_BROWSER_EXECUTABLE"
npm run test:candidate -- "$NEW_EXTERNAL_DIRECTORY"
```

This installs one archive outside the checkout, checks installed dependencies and runs the test harness against copies of the installed package files. It writes `clinx.tgz`, `evidence.json`, logs and screenshots. Each phase checks the file digest set again. The host tests start the real local processes with isolated settings and deterministic local responses. They do not measure live model quality. The tests use an Android protocol fixture. They cannot qualify physical devices. The standard campaign includes the SQLite load test. Add `--million` at the end for the explicit PostgreSQL workload described in the performance guide. This needs extra time and space. Keep the output private and inspect omitted phases, failures and logs even after retries. A skipped test or missing host prevents the campaign from reporting a complete engineering run.

## Interpret results

A successful query returns the current state, which can be incomplete. Check the returned fields. `execution run-plan` exits unsuccessfully on blocked or unfinished steps. `device run` requires a completed process, a passing observation and a receipt. An approved probe requires all requested checks to pass and still apply, including exploratory checks, and the work to be ready for review. Delivery requires a current result awaiting review. `evaluate grade` returns failed items in `failed` even if grading itself completed. An incomplete `qualify verify` exits unsuccessfully. None of these commands gives deployment permission.

Use a separate evaluator and a preregistered study for performance or outcome comparisons. Keep actual users, model responses, devices, eligible tasks, versions, access, costs and follow-up windows documented. Keep errors and interventions in the denominator. Neither a signed file nor a local test can establish user benefit.
