# Run one reviewed operation

[中文](execution.zh-CN.md)

Use a private local state directory on macOS or Linux. `--state` overrides `CLINX_HOME`, which defaults to `~/.clinx`. A trusted program runs with your OS identity and inherited environment. The runner excludes Clinx environment variables such as team credentials and connection URLs except for the three operation identifiers below. Other programs’ credentials, configuration and hooks remain available. Review the executable, its interpreter, host configuration, hooks, model costs and project first. Process groups limit lifecycle only. Tools can create independent processes or external effects.

Start with an existing directory and a trusted absolute executable. Save a request outside the project. This example prints one line using a system command.

```json
{
  "id": "hello-1",
  "host": "command",
  "cwd": "/tmp",
  "executable": "/usr/bin/printf",
  "args": ["hello\\n"],
  "timeoutMs": 5000,
  "maxOutputBytes": 4096
}
```

```sh
clinx execution hosts
clinx execution preview --work example --file request.json --json
clinx execution run --work example --file request.json --approve "$DIGEST"
clinx execution status --work example --id hello-1
clinx execution history --work example --id hello-1
clinx execution list --unknown
```

Set `DIGEST` to the reviewed preview digest. Only `run` launches the request. The preview binds the state path, current user, operation, work, executable bytes, resolved directory and declared inputs. Use `inputs` for existing relative files the result depends on. Edits before dispatch invalidate the preview. This check cannot detect undeclared dependencies, live edits during execution or every filesystem race. Use separate checkouts for writes. The optional `targetRevision` is an opaque identity. A caller can bind its own live authority check through `execute`. The optional `expiresAt` is Unix time in milliseconds. Use a new ID and a new review for a distinct operation. Repeating an identical ID and original approval reads the recorded state even if the operation changed its files.

The default wall budget is 120 seconds and the combined output budget is 256 KiB. The maximums are one hour and 8 MiB. A timeout, cancellation or excess output stops the local group. Confirm side effects separately. The result carries process status independently of validation. Exit zero does not establish test coverage or acceptance. Output is returned on the original run. Only set `retainOutput` to store output locally when appropriate. Pending approval details can contain sensitive content. Do not share the state directory or put secrets into command arguments, prompts or files.

## Connect a host

Choose an installed executable with `host` set to `codex` or `claude`. Replace `args` with a `prompt`. `hosts` describes the adapter contracts without probing installations. Launching real hosts can use their configured model accounts. Confirm that the selected host and environment permit sending this work.

| Host                              | Supported scope                                                                                                                                                                  | Limits                                                                                                                                                                       |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex app-server v2 over stdio    | New thread or an explicitly selected inactive `session` in the same directory. Requires user review routing and untrusted-command approval. Read original retained turn history. | No lock against other native clients. No automatic replay, detached approval or persistent grant. Configurations returning broader sandbox or approval settings are refused. |
| Claude Code print and stream-json | A new session, default permissions and restricted built-in tools. Requires a matching result with no reported permission denials.                                                | No interactive approval forwarding, original-turn query or resume. Check unresolved effects in the host.                                                                     |

Keep `run` open. In another terminal, read the same work and operation with `status`. Review the full pending command or patch. Supply its exact question digest and the original approval.

```sh
clinx execution answer --work example --id turn-1 --approve "$DIGEST" --question "$QUESTION" --decision allow
clinx execution cancel --work example --id turn-1 --approve "$DIGEST"
clinx execution inspect-host --work example --file request.json --approve "$DIGEST"
```

Use `deny` to decline one request. Cancellation is a separate action. The history view retains the latest 256 local transitions with a truncation indicator. Saved and claimed are distinct. Neither proves delivery. A disconnected request never moves to a new session. `inspect-host` starts the reviewed Codex executable for a read of the original thread and turn, without submitting a turn or replacing the original outcome.

The query and its helpers share one time limit, the shorter of `timeoutMs` and 15 seconds. After a matching reply and a clean exit of the query process, Clinx waits for the local process group to disappear within that limit. This extra wait applies only to readback. Interrupting the query with Ctrl+C stops its local group. A cancelled, timed-out, over-budget or otherwise unsuccessful query exits nonzero and reports `hostState` as `unknown`. Check `queryState` for the read itself and `recorded` for the original local outcome. A successful read cannot release an unknown operation’s resources.

A missing heartbeat after ten seconds makes the operation unknown. Its resource reservation remains in force. Inspect the original process, host history and external effects. Only after independently confirming the holder stopped, release the quarantine with `clinx execution release --work example --id turn-1 --approve "$DIGEST" --review "How I verified shutdown and effects"`. This records a manual check and preserves the unknown result.

When selecting an existing Codex `session`, supply `priorTurn` to require a specific last turn. Clinx checks the thread before resumption and checks the returned history again before submitting. An extra turn, a busy thread, incomplete history or an unconfirmed response stops submission. This is a point-in-time check. Another client could still act after the final read. Avoid using the conversation elsewhere during the operation. If a native host exits after submission without confirming a final result, check the original effects. An abnormal exit alone cannot establish failure.

The [personal workbench](delivery.md#check-the-last-delivery-before-starting-another) can look up a recorded turn from the original execution binding without reconstructing the prompt. `latest` and `idle` describe the observed history. They grant no further authority.

For a native action, `additionalWriteRoots` is an optional list of up to 11 canonical absolute directories outside the working directory and private state. It requires exclusive execution without a resource list. Preview binds directory identities. Codex must confirm workspace write mode before a turn with the extra writable roots. Claude receives `--add-dir`. Review directory-wide access, local host rules and potential costs. For [delivery](delivery.md), select linked edits with `host.writeLinks` in the plan.

## Parallel work and a real join

A plan contains `steps`, each with a `request` and optional `after` array of prerequisite IDs. `parallelism` defaults to 1 and allows up to 4. Preview with `execution plan --work example --file plan.json`. Run with `execution run-plan --work example --file plan.json --approve "$PLAN_DIGEST"`. A changed plan requires review. A completed step means its process completed. Add an explicit downstream integration command using the actual outputs.

By default operations serialize. For parallel execution list all shared resources in each request, for example `["port:7100","database:sample","cache:client"]`. Empty declarations, shared names, overlapping directories and the same selected native session serialize in this local state. The lock service cannot discover undeclared sharing or coordinate different state directories. Use isolated data and caches. Commands receive `CLINX_WORK_ID`, `CLINX_EXECUTION_ID` and `CLINX_RUN_KEY`. Conflicting steps in a batch retry reservation after another step finishes. Externally held locks block those steps. Unrelated steps can proceed after a failure.

## Test boundaries

`node --test test/execution.test.mjs` exercises bounded commands, resource conflicts, recovery and protocol doubles. After building, explicitly set `CLINX_TEST_CODEX` and/or `CLINX_TEST_CLAUDE` to trusted absolute binaries and run `node --test test/execution-hosts.test.mjs` for native integrations. These run with disposable homes and loopback deterministic model responses. The Codex case requests a real local write through a scoped approval and then queries the original turn. The Claude case checks a text result. These tests establish host transport behavior under those conditions, with no live model quality or account claim.
