# clinx — personal delivery and team collaboration

clinx brings projects, requirements, teams and reusable resources into one
product. Plan and follow delivery in your local app; share requirements, services,
knowledge, skills and results with a team. Code paths and execution stay on each
developer's machine.

[简体中文](README.zh-CN.md) · [Install](docs/en/installation.md) · [Start](docs/en/cold-start.md) · [Documentation](docs/en/README.md)

Install the reviewed local package using the [installation guide](docs/en/installation.md),
then open clinx from a directory you own. The package requires macOS or Linux,
Node.js 22.16 or later, and npm; it is not published to the npm registry.

## Open the product

```sh
clinx open
```

In an interactive terminal, clinx opens the system browser and prints its private
local URL. Use `--no-browser` to open it yourself. Keep the terminal running; stopping
the instance closes the local service and any team services or Codex process it started.

Use **projects** to organize continuing delivery, **work** to express outcomes and
acceptance, **resources** for service guidance, knowledge and skills, and **teams**
for shared requirements, members and results. You can create or join a team before
configuring a code workspace. Local source paths and execution permissions remain
on each developer's machine.

Project and resource edits are persistent and versioned. The team can retain actual
attachments as well as authoritative links; archived projects and resource history
remain available. A source URL, member statement or saved result is shown with its
actual provenance and does not become an automatic acceptance decision.

Use the [team delivery flow](docs/en/team-workflow.md) to adopt a reviewed requirement,
share a group of exact result files, review acceptance item by item and continue saved
feedback. Public GitHub issues and selected resource versions can be read, compared
and explicitly adopted as task materials.

### From a goal to a result

With a local workspace and Codex connection ready, describe the desired result on
Home and choose **Start delivery** (`开始交付`). When the project and source scope are
unambiguous, this saves the requirement and starts its delivery in one action.
A different retained draft is preserved; unclear scope or an unconfirmed earlier
submission is resolved before continuing the original request.

The current-work view puts execution and requests needing your decision first.
**Plan and acceptance** is a compact, expandable summary; empty planning forms are
not prerequisites. Normal engineering work uses a persistent native Codex Goal.
Use an explicit planning entry for proposal-only work; a finished planning turn
does not complete a delivery or release dependent work.

Open the saved result to try its recorded experience entry and read the verification
summary. Beside the exact result, **Send and continue editing** (`发送并继续修改`)
saves and rereads the feedback, then continues with its exact ID, sequence and digest.
**Record only** (`仅记录`) saves feedback without starting work. A technically
completed Goal, an intact file and a passing check are separate from business acceptance.

Starting work comes from an explicit action retained across navigation, not from URL
parameters. Refresh and observation inspect existing work. An unknown submission or
reply is reconciled against its original identity and is not automatically resubmitted.
Native permissions and necessary approvals still apply; clinx does not expand them.

After a local Codex restart, continuing delivery checks the original Goal and
thread through the selected host. If an acknowledged Goal has an uncertain status,
enter the continuation request and choose **Verify and continue** (`核对后继续`).
A new delivery on the same requirement requires a freshly confirmed complete or
paused Goal and an inactive thread. The earlier uncertain record is preserved;
this check does not resume the old Goal or reuse its approval requests.

Use `clinx open --allow-checks` when the separate project-check runner should be
available, then review its plan before running it. `clinx workbench` remains
compatible; `clinx review` provides a read-only default.

Start with the [short product guide](docs/en/cold-start.md). For self-hosting, member
permissions, consistent backup and recovery, see [team operations](docs/en/team-service.md).
The [CLI reference](docs/en/cli.md) and [advanced local tools](docs/en/local-review.md)
cover precise capabilities. The team service does not configure local agents,
grant upstream permissions, or provision SSO and CI systems.

## Use Skills with your existing agent

The product does not require installing a Skill first. The independent
[`clinx-delivery`](skills/clinx-delivery/SKILL.md) and
[`clinx-knowledge`](skills/clinx-knowledge/SKILL.md) Skills are another way to
use clinx's engineering method with an existing agent, including without the CLI.
They guide software changes and reusable investigations through
**Discover → Contract → Build → Verify → Learn**.

See the [independent Skill setup](docs/en/installation.md#optional-use-skills-with-an-existing-agent),
[hands-on delivery tutorial](docs/en/hands-on.md), and
[knowledge tutorial](docs/en/knowledge.md). The
[collaboration guide](docs/en/collaboration.md) explains how to express intent and
authority; the [CLI reference](docs/en/cli.md) covers advanced automation and records.

## Scope and evidence

For a readable review of one recorded task, use [delivery review and scenarios](docs/en/delivery-review.md).

clinx is independent of application language, framework, and deployment platform. It reuses the project's own build, test, browser, and platform tools.

A local pass supports only what that check observed. It does not establish remote state, integration acceptance, release authorization, or the correctness of saved knowledge. Commands run with the current process permissions, environment, and network access. clinx is not a sandbox, agent runtime, environment builder, or deployment system.

[Verification](docs/en/validation.md) describes repository and distribution checks. [Evaluation](docs/en/evaluation.md) covers agent-outcome experiments; general productivity gains have not been established. See [Security](SECURITY.md) for trust and sensitive-data boundaries.

MIT licensed. Public interfaces are the Skills, CLI, and JSON Schemas. The CLI has no telemetry or automatic publication.

[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md)
