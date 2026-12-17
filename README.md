# Clinx

[简体中文](README.zh-CN.md) · [Method](method/README.md) · [From document to checks](docs/brief.md) · [Work and review](docs/work.md) · [Team operations](docs/team.md)

Keep a software change tied to what its users must be able to do. Find the relevant project, make a small falsifiable prediction, run authorized tools, compare the actual consumer with the expected behavior and return the result to the person who owns the decision.

## Use the method anywhere

Start with [the method](method/README.md). Both [delivery](skills/clinx-delivery/SKILL.md) and [knowledge](skills/clinx-knowledge/SKILL.md) have their own references. Read the procedure directly or install the selected directory with your agent's normal controls. These paths require no CLI or team account.

## Use the optional local workspace

From a source checkout on macOS or Linux with Node 24.20 or later and npm available, run

```sh
npm ci
npm run build
node bin/clinx.mjs assess "Keep the selected district when changing pages" --root examples/routes
node bin/clinx.mjs serve --root examples/routes
```

For a small change in your current conversation, add `--session` to `assess`. Review and copy the note without registering work. In the browser, choose **查看建议**. Use **保存工作** when you need to track a delivery. A [developer handoff](docs/work.md) can include a command for returning the build to the same work. Check **收到的反馈** for open reports on work you execute.

For repeat visits, run `node bin/clinx.mjs project bind routes --root examples/routes` in the checkout. Reopen with `node bin/clinx.mjs serve --project routes`. The home page lets you resume a draft you explicitly saved here and lists matters that need your attention. Expand **工作信息与更多操作** in the work details to pin one item. See [directory selection, recovery and privacy](docs/work.md).

Use `clinx help COMMAND` or `clinx COMMAND --help` for usage, including `clinx assess --help`, `clinx capture help` and `clinx probe help`. For a command group, `clinx deliver run --help` shows the group instructions. Help does not open a workspace or contact the team. Add `--json` for a JSON string.

Open the printed local link privately. The link gives access to the personal workspace while the process is running. Close it with Ctrl+C. The browser UI currently uses Chinese. Describe the change, review the proposed examples, and confirm your scope. Static analysis does not run project commands. Selecting a capability does not install it in a host or authorize execution.

If a filtered list looks right but opens the wrong record, [connect the running page and service](docs/delivery.md). Choose the filter and button on the live page. Optionally follow the result in both the filtered and default lists, then check their record identifiers. This needs a trusted, repeatable local application and an additional button that opens a result without network access.

If you know the address of a trusted, running local static site but are unsure which checkout it uses, [match the site to your files](docs/delivery.md#connect-a-running-site). Pass the candidate directories, site URL, browser and editor at startup. An explicit browser visit can identify matching files and suggest visible controls. Review the matched directory, protected text and editable files. On an isolated test page, try a repeatable button and select the results to check on future deliveries. When the click itself reveals a bug, select the wrong value and specify what it should show. For a record under a named disclosure, expand it and check a specific field and its type. Connecting does not start the editor.

For a trusted local site, [prepare a delivery profile](docs/delivery.md) and start the workspace with `clinx serve --root "$PROJECT" --delivery-profile "$PROFILE"`. For a clear change, type the outcome and use **核对本机交付** to review the goal, checks and run together. You can edit the proposal first. Only **保存并授权本次交付** saves and starts this request. Refresh to return to its results. Treat this private link as permission to authorize the configured programs.

When a page and a service are in separate projects, you can [build checks from two live interactions](docs/delivery.md#build-checks-from-two-live-interactions). Choose a filter and a button, then compare with a trusted reference or correct the expectations yourself. With the prepared profile, [reproduce the problem before editing](docs/delivery.md#reproduce-before-editing). A prepared profile can cover both projects. Clinx compares what the browser sent with a matching direct check, then offers a narrower file list for separate review. You can stop after seeing the comparison.

To install from a reviewed build, run `npm pack` after building, then install the resulting tarball with `npm install --global /absolute/path/to/package.tgz`. You can also use a project-local installation. In the following guides, replace `clinx` with `node /absolute/path/to/bin/clinx.mjs` when running from source.

| Goal                                                                       | Guide                                  |
| -------------------------------------------------------------------------- | -------------------------------------- |
| Find likely files, sources and verification options                        | [Context](docs/context.md)             |
| Define a goal, inspect a candidate, follow feedback and issue decisions    | [Work and evidence](docs/work.md)      |
| Select and maintain a version for a task                                   | [Skills](docs/skills.md)               |
| Approve a specific action or inspect an interrupted host                   | [Execution](docs/execution.md)         |
| Authorize a local implementation and limited repair cycle                  | [Delivery](docs/delivery.md)           |
| Check the actual browser and service together                              | [Consumer tests](docs/probes.md)       |
| Assess an installable service, restart, concurrent use and a durable queue | [Outcomes](docs/outcomes.md)           |
| Inspect Android instrumented flows                                         | [Devices](docs/device.md)              |
| Work with separate identities and server-side decisions                    | [Teams](docs/team.md)                  |
| Review a proposed improvement over new assignments                         | [Evaluation](docs/evaluation.md)       |
| Inspect, back up and restore a workspace                                   | [Operations](docs/operations.md)       |
| Bind a package to independent reviews                                      | [Qualification](docs/qualification.md) |
| Reproduce local stress tests                                               | [Performance](docs/performance.md)     |

## Verification

`npm run check` covers strict type checks, build, repository checks and the automated suite. Run `npm run test:package` outside the normal source execution path via its disposable install. `npm run test:postgres` and `npm run test:ops:postgres` require local PostgreSQL server tools. `npm run test:browser` and `npm run test:maven` use Chromium, with the latter also requiring JDK 17 and Maven. Set `CLINX_BROWSER_EXECUTABLE` to an absolute tested browser executable, or install the matching browser with `node_modules/.bin/playwright-core install chromium`. See [validation](docs/validation.md) for optional real-host and deployment checks.

Clinx retains scoped, time-sensitive observations. Automated results do not constitute human acceptance, production deployment, a claim of complete requirements, or measured productivity improvement. Use only trusted programs and dedicated working directories. The execution bridge uses the current OS account and host configuration. It provides no isolation against a hostile program.
