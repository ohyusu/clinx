# Engineering context

Ask for one or more explicit local project directories. The assessment does not create work, run project commands, connect to a host or grant write access.

```sh
clinx context assess --goal "Filter by tier and preserve the selection on page 2" --root ./web --root ./service --json
```

The first three suggested pins give the source ID, relative path, line, content digest and reason for reading. Inspect the proposed counterexample and neighboring behavior before adopting a goal. Example cases are proposals. Verify the actual URL, request, loaded build and data before relying on a route. Checks include the declaring file, its digest, the working directory and argument vector. Review scripts and the environment independently before execution. Readiness is unknown.

A request for diagnosis normally leads to a read-only plan. Inspect the suggested lines and available observations, then explain the likely cause and the facts that could disprove it. A direct request to reproduce or run tests can add proposed run steps. A request to keep the investigation static prevents that. Proposed examples and plans grant no authority to run or edit. Check the original wording, especially when a quoted UI label is itself an instruction.

In the workbench, open the scope selector before asking for suggestions to narrow this request. A selected limit disables direct delivery. Use `--limit` with `clinx assess`, `clinx context assess` or `clinx draft` to set an explicit ceiling. Inspect `intent.scope` in the assessment JSON for the proposed outcome, edit scope and run scope. Stored goals retain the limit. A ceiling cannot override a tighter restriction in the request. The assessment only reads files, including when it suggests a follow-up action.

When the answer needs a specific form, choose the written result in the workbench or add `--result` to the same three commands. Leave it unset for automatic interpretation. For example, “Explain why and paste the diff here. Do not edit anything.” requests both parts without a selector. Choose `explanation` for an investigation, `patch` for a proposed diff in the answer, or `both` for the explanation and diff together. The last two choices never call for project edits or execution. In particular, `--result patch` specifies text even when `--limit patch` allows a workspace edit. Read and test ceilings exclude patch results. If the request explicitly rules out a selected result, resolve the conflict before saving. Check the full request and restrictions even when no conflict is reported. Language interpretation can miss a restriction. No choice grants permission to run tools.

The assessment retains review excerpts in `intent.protect`. Only suggested restrictions that preserve the scope of the full request enter `intent.restrictions` and the editable draft. For example, “Explain why this happened. Then send a patch without running anything.” still requests a patch. Separately entered restrictions continue to apply. Read the original request before acting.

| Limit        | Proposed result                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| `read`       | Explain from existing material.                                                                           |
| `tests`      | Investigate with at most existing local tests, subject to a separate authorization and side-effect check. |
| `patch-text` | Return a diff in the response without editing or running the project.                                     |
| `patch`      | Suggest an authorized edit and a diff, with no commands or automatic delivery.                            |

These limits apply to Clinx planning and delivery. They do not sandbox an editor or govern independently invoked tools. Check quoted labels and instructions together before proceeding. For saved work see [written answers](work.md).

An interruption can leave progress ahead of the file, behind it, or consistent. A rewrite of only the remaining rows can also lose the prefix. Check the actual output for both omissions and duplicates. The tool can suggest a read of earlier rows, a loop start, or a slice chosen by an external parameter even when it cannot identify a checkpoint. Inspect who supplies the starting position. These locations do not prove that retries are safe or broken.

For interrupted exports and downloads, compare the final file with an uninterrupted run on the same input. Include two valid rows with the same display name. Check identifiers, order and format, especially at the interruption. If the input can change between attempts, first settle which batch a retry should use.

Include the command you ran, such as `npm run monthly` or `node tools/list.mjs`, with a path relative to the authorized root. Multiple commands, directory changes and unrecognized options may require clarification. Without a supplied entry, the tool looks for simple manifest scripts and prefers connected writes and progress updates. It does not run the scripts, load project configuration as code or request write access.

For local JavaScript and TypeScript the tool parses syntax and scopes in the snapshot. It can follow some named imports, aliases, CommonJS bindings, directory main entries, function calls and simple factory returns. Check the line that writes a record and the line that advances progress separately. JSON data is not treated as executable code. A missing module or runtime selection may leave a useful progress location. Confirm the missing entry, dependency or selector without disclosing credentials or private parameter values.

The next step identifies the lines to compare, a missing dependency, the runtime selector, or the possible entries. Only share the command and non-sensitive context needed to distinguish them. For a temporary write followed by a rename, check whether the destination is actually read on restart. If only links were omitted from a single root, the tool may still suggest an internal progress write. It never follows the links or picks a writer from that incomplete view. A missing reference can be caused by a link, excluded path or absent file. Inspect the actual run before drawing conclusions.

Analysis is bounded by the scanned files, 16 entries, 96 modules, 524288 UTF-16 code units in total and a syntax traversal budget. Clinx loads its own TypeScript dependency on demand. Indirect callbacks, conditionals, external packages, custom loaders and mixed builds can be missed or misattributed. Imports, calls and loops provide static clues. Confirm the loaded program, output and progress files before editing.

### Check the actual files after a retry

For example, two items with the same name might have IDs 7 and 9. Removing duplicates by name loses an item. Independently establish the expected file for one input batch. Use the actual entry for an uninterrupted run and for a run interrupted and retried. Only interrupt work in an authorized, recoverable environment. Retain the interruption point, input and build identities. When writes have stopped, run this in a trusted local environment.

```sh
clinx context compare --root ./batch --expected checked.tsv --normal normal.tsv --recovered retry.tsv --format tsv --key id
```

Use three relative paths to distinct regular files under one explicitly selected directory. Parent traversal, symbolic links and hard links are rejected. Use a stable directory. The tool does not isolate other processes. Each file is limited to 4 MiB and 50,000 data records. Use UTF-8, LF or CRLF and at most one leading BOM. CSV and TSV require up to 256 unique nonblank headers, comma and tab delimiters respectively, double-quoted fields and doubled quotes for escaping. NDJSON requires one object per line of at most 256 KiB. Duplicate properties and inexact numbers are unsupported. Choose one column or top-level field as the key. Its value must be a nonblank string or safe integer. Numbers and strings are distinct. If valid records reuse keys, first establish a separate record identity.

Add `--json` for digests, counts and the first example of each difference. Record numbers start at one and exclude headers. Duplicates count extra copies. Extra keys count distinct unknown IDs. Order compares first occurrences of shared keys only. Changed contents can overlap duplicates. Raw field values are omitted. Only two byte-for-byte matches against a valid reference return `match` and exit 0. Even a line-ending or column-order change returns `different`. Repeated reference keys, empty samples, unstable reads and invalid formats can return `inconclusive`. Usable differences on the other path are retained. Differences, uncertainty and command errors all exit nonzero. This check does not run the exporter, repair files, establish batch or build identity or record acceptance.

### Other engineering clues

The graph follows literal requests, common route declarations, simple imports, package dependencies and basic CODEOWNERS prefixes. In JavaScript and TypeScript it also checks same-origin `new URL` calls passed directly to `fetch` or through a local constant within 20 lines. Simple query parameter updates are allowed. Other statements, dynamic paths and unfamiliar origins interrupt tracing. For an explicitly named path with one matching request and handler, suggestions prioritize those locations and conditional query parameters. Path matching cannot establish the HTTP method, proxy behavior or actual runtime binding. These are static clues. Dynamically generated routes, aliases, runtime resolution and complex ownership rules may be missing. Sources can form cycles. Action prerequisites must be acyclic. Only the ready list reflects current prerequisites. Waves are forecasts and a shared resource requires serialization. The planner never executes actions. A human must establish control coverage, write authority and an isolated verification target. Comparing assessments highlights changed inputs and affected consumers without refreshing active work.

For a Java service, try the bundled example from the source checkout.

```sh
clinx context assess --goal "Trace /departures to the Java dependency" --root ./examples/routes --json
```

The three suggestions lead from `web/routes.js` to `Departures.java` and then to `Schedule.java`. The Java edge points to the call, the type declaration and both POMs. Changes to either manifest or a newly ambiguous reference can affect the page when comparing two assessments. Verify the resolved JAR and its actual use separately.

The scanner recognizes simple explicit imports and same-package calls such as `Schedule.find(...)` or `new Schedule(...)` with a unique top-level type in a matching Java filename. It associates files with the nearest scanned POM. Across Maven modules it requires a unique direct compile dependency on an unclassified JAR with literal group, artifact and version. A project may inherit literal group and version values from its parent declaration. The scanner does not follow parent paths, resolve properties, apply profiles, infer transitive dependencies or run Maven. It skips Java and Maven inference when discovery is incomplete. Complex syntax, wildcard imports and nonstandard source layouts may require manual inspection.

Discovery accepts UTF-8 files from supported source, configuration and guide types. It skips symbolic and multiply linked files, hidden entries except .github, generated directories and common secret names. These filters cannot identify all sensitive content. Use an explicitly authorized local checkout. Roots must be distinct and non-overlapping. Source IDs bind local directory identity. Snapshots cover selected bytes, not a full Git tree or a transactional view. Recheck before acting. A mutable directory shared with untrusted writers requires separate isolation.

Each assessment permits up to 12 roots and 24 MiB overall. Per root the limits are 6,000 entries, depth 12, 900 files, 6 MiB total and 256 KiB per file. The graph considers at most 2,400 files, 180,000 lines, 1,600 characters per line, 8,000 clues and 1,800 edges. Inspect omissions and partial flags. Missing clues cannot establish absence.

## Read-only GitHub review

```sh
clinx context pr --repo OWNER/REPO --number 9 --head EXPECTED_SHA --app APP_ID --require consumer --run RUN_ID --artifact app --json
clinx context review --file review.json --repo OWNER/REPO --head EXPECTED_SHA --json
```

Only `pr` makes network requests. It uses public GitHub GETs, reads no credentials, follows no redirects, and never writes checks. Pin the expected 40-character head, producer application ID and required check names. Optional artifact checks require an exact workflow run. The adapter reads the [pull request](https://docs.github.com/en/rest/pulls/pulls#get-a-pull-request) before and after the [head check runs](https://docs.github.com/en/rest/checks/runs#list-check-runs-for-a-git-reference). It can also inspect [workflow artifacts](https://docs.github.com/en/rest/actions/artifacts#list-workflow-run-artifacts). A successful provider report only describes that check. Test counts, loaded artifact identity and user acceptance require separate evidence. A changed head or base, revoked access, an unpinned producer, absent artifacts or partial listings prevent a positive inference. Review older or missing suites at the provider. Limits include five check pages of 100 entries, one artifact page, 4 MiB per response and a 20-second request window.

Offline `review` takes a UTF-8 JSON file up to 1 MiB containing GitHub response objects under `pull` and `checks`, optionally `workflow` and `artifacts`. Imported content remains unverified even when every ID matches.
