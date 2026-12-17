# Reuse an existing project's workspace definition

[简体中文](../zh-CN/workspace-reuse.md)

A workspace definition shares reviewed source identifiers, input selection, context references, and check definitions. Each machine supplies its own directory bindings. Applying the result creates or updates the ordinary `clinx.config.json`; the existing task, execution, and evidence models continue to use that configuration.

This is explicit configuration reuse. It does not synchronize another developer's checkout or keep two workspaces automatically up to date. A source ID is a declared project identity, not verification of a Git remote or repository owner.

## Export from a configured workspace

Run the export in the coordination directory that owns the configuration:

```sh
clinx --root ./coordination workspace export --json > workspace-export.json
```

The JSON result contains:

| Field                    | Meaning                                                                   |
| ------------------------ | ------------------------------------------------------------------------- |
| `definition`             | Portable version-1 definition: `name`, `sources`, `context`, and `checks` |
| `definitionDigest`       | Digest of that normalized portable definition                             |
| `configDigest`           | Digest of the exporting machine's current configuration bytes             |
| `executed` / `readiness` | `false` / `not-checked`                                                   |

Every exported source retains its `id`, `inputs`, and `exclude`. Its local `path` is omitted. Context references and check arguments keep their declared meaning, including side-effect classifications and result formats. Export reads the configuration; it does not package source contents, task records, or execution history.

Review the exported text before sharing it. Command arguments and descriptions can themselves contain private values or machine-specific text. Export preserves them accurately and does not claim to remove secrets or rewrite commands for another operating system.

## Bind the definition on another machine

The receiving coordination directory and selected source directories must already exist. Use the actual IDs in the exported definition. A relative binding path is resolved from the receiving coordination directory; an explicit absolute path is also supported.

This example uses an exported source called `app` and an existing sibling checkout at `../app`:

```sh
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

const exported = JSON.parse(readFileSync('workspace-export.json', 'utf8'));
const request = {
  definition: exported.definition,
  bindings: [{ source: 'app', path: '../app' }],
  expectedConfigDigest: null,
  reason: 'Reuse the reviewed project definition with this local checkout'
};
writeFileSync(
  'local-binding.json',
  JSON.stringify(request, null, 2) + '\n',
  { flag: 'wx' }
);
NODE

clinx --root ./new-coordination workspace preview --file local-binding.json --json > binding-preview.json
```

There must be exactly one binding for every source in the definition. Unknown, duplicate, and missing bindings are refused. Two source IDs cannot resolve to the same directory.

`expectedConfigDigest: null` means the receiving workspace has no configuration. An invalid, unreadable, or symlinked configuration is an error, not an empty workspace.

For an update, first run `workspace export --json` against the **receiving** workspace and place its returned `configDigest` in the request. Do not use the exporting machine's digest as the receiving machine's version.

## Review the preview and apply it

The preview resolves the selected local files, hashes their input scope, checks context and source references, checks working directories and result-file boundaries, and examines current task references. Shared context exclusions retain their precedence. Excluded content is not read merely to make an import succeed.

Review the resolved roots, changed sources and methods, command arguments, context entries, current-task impact, and configuration mode:

| Mode        | Result of applying the reviewed input                                                                          |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `create`    | Create the missing `clinx.config.json`                                                                         |
| `replace`   | Replace the current configuration and retain its previous raw bytes and file metadata in configuration history |
| `unchanged` | Preserve the existing configuration bytes without a configuration rewrite                                      |

The output's `digest` identifies this preview, including the local configuration version, selected input observations, task contracts, bindings, and review reason. Changing any of those relevant inputs requires a fresh preview.

After reviewing `binding-preview.json`, copy its digest into an apply request:

```sh
node --input-type=module <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

const request = JSON.parse(readFileSync('local-binding.json', 'utf8'));
const preview = JSON.parse(readFileSync('binding-preview.json', 'utf8'));
writeFileSync(
  'reviewed-binding.json',
  JSON.stringify({ ...request, expectedPreviewDigest: preview.digest }, null, 2) + '\n',
  { flag: 'wx' }
);
NODE

clinx --root ./new-coordination workspace apply --file reviewed-binding.json --json
```

Apply repeats the checks before and under the existing workspace writer lock. A changed configuration, selected input, context file, or current task contract prevents the stale preview from being applied. The operation records project configuration; running checks or starting agent work remains a separate explicit action.

## When the configuration is itself an input

An existing definition may select `clinx.config.json` as one of its source inputs. On a new machine, the preview can account for the exact configuration bytes that apply would write, even though that file does not yet exist.

The `plannedConfiguration` field distinguishes this plan from observations of existing files:

- `observation: "planned"` identifies a plan.
- `current` records whether a real configuration was present when inspected.
- `digest`, `bytes`, and `mode` describe the proposed file.
- `selectedBySources` identifies source fingerprints that include those planned bytes.

Only the receiving coordination directory's own `clinx.config.json` can be projected. The preview does not invent another checkout's same-named file or a missing parent directory. Other missing source inputs still fail. Context references continue to require their real files; a planned configuration does not silently become a readable context document.

For an unchanged configuration, the plan retains the actual current bytes, including formatting. For replacement, it describes the proposed replacement while the old file remains present. Ordinary runtime fingerprinting continues to read actual files.

If a source selects the whole coordination directory, explicitly keep mutable clinx metadata outside that selection, typically with `exclude: [".clinx"]`. The import does not silently change the shared input definition to hide writer locks or generated records.

## Preserve current task scope

New and revised tasks already record their selected source IDs explicitly. Reusing a definition does not rewrite those task contracts.

Older contracts may omit `sources` and therefore mean all configured sources. A definition import or source registration that would change that source set is refused until the affected task's source selection has been explicitly reviewed. The error names `clinx/tasks/<id>/contract.json` and points to `task revise`. Use `clinx task revise --help` for the existing revision workflow.

The checks also reject removing a selected source or referenced check, or moving a check outside a task's selected sources. A damaged current contract or an inspection that exceeds its bounded budget is an explicit blocker; a partial task list is not sufficient to authorize the change.

Preserving these references does not mean every configuration edit is semantically unchanged. Editing source input selectors, context, or check definitions can make previously prepared execution plans or evidence inapplicable. Existing version and applicability checks still decide that.

## Use the workbench interface

Open the workspace setup view and its reusable-definition entry at `/workspace-definition`. The page can read the current definition, download it, or load a pasted/uploaded definition. It accepts either the portable definition itself or the complete CLI export result.

Bind every listed source to a local directory, provide the review reason, and request a preview. Expand the shared references and commands, inspect the changes, then explicitly confirm saving. Editing the definition, paths, or reason invalidates the previous preview. The page retains the user's draft when it asks for a fresh read or preview.

The normal `workbench` editing profile provides the relevant configuration capabilities. For a separately started `review` interface:

- Creating a configuration through this page requires `--allow-workspace-setup` and `--allow-check-writes`.
- Replacing an existing configuration additionally requires `--allow-source-registration` and `--allow-source-relocation`.
- Reading/exporting the current configuration remains available without enabling import.

Those capabilities allow the reviewed configuration write. They do not grant check execution, native-host authority, or acceptance of a result. The browser currently accepts definition text up to 256 KiB; the HTTP binding request has a 1 MiB limit. Oversized input is rejected explicitly.

## Recover from an uncertain response

Read the receiving workspace again with `workspace export --json` and inspect the current configuration and the returned apply history path before preparing another write. The history record uses `phase: "prepared"`: its existence alone does not prove the replacement reached the configuration file.

An unchanged definition can be reviewed again against the new current configuration digest. A stale request is not forced through, and previous task/history records are retained. Static success means the reviewed configuration was recorded; readiness, execution success, and business acceptance require their own evidence.
