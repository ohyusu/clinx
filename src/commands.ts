import { Fault } from './identity.js';
import { artifactHelp } from './artifact-command.js';
import { briefHelp } from './brief-command.js';
import { contextHelp } from './context/commands.js';
import { deliveryHelp } from './delivery/commands.js';
import { deviceHelp } from './device/commands.js';
import { evaluationHelp } from './evaluation/commands.js';
import { executionHelp } from './execution/commands.js';
import { operationsHelp } from './operations/commands.js';
import { outcomesHelp } from './outcomes/commands.js';
import { qualificationHelp } from './qualification/commands.js';
import { skillsHelp } from './skills/commands.js';

export const help = `Clinx   ·   Engineering work and delivery
  clinx help COMMAND                  Read usage without opening a workspace
  clinx COMMAND --help                Add --json for a JSON string

Read first, without running project code
  clinx brief help                   Inspect a local document and select excerpts
  clinx assess "Goal" [--project ID] [--root DIR ...] [--result explanation|patch|both] [--limit read|tests|patch-text|patch] [--brief SELECTION.json] [--session]
  clinx rehearse allocation|filters [--path ID]  Compare possible outcomes offline
  clinx patch help                   Compare a proposed patch with selected local originals
  clinx context compare --help       Compare an expected file against normal and recovered exports
  clinx context help                 Static analysis and read-only review
  clinx skills help                  Select, install or inspect portable skills

Work on a goal
  clinx project help                 Remember authorized directories on this machine
  clinx serve --root DIR [--root DIR ...] --connect-site http://127.0.0.1:PORT/
    --browser PATH --host codex|claude|command --executable PATH [--editor FILE]
    [--site-config FILE] [--save-profile NEW_FILE]
    [--check-api PATH [--reference-site http://127.0.0.1:PORT/]]
  clinx serve [--project ID] [--binding VERSION] [--work ID] [--root DIR ...] [--port N] [--delivery-profile FILE]
  Private workspace. Connect a trusted site or select a reviewed profile to enable local delivery.
  Review each run in the browser. Keep the link private.
  clinx draft "Goal" [--project ID] [--root DIR ...] [--result explanation|patch|both] [--limit read|tests|patch-text|patch] [--brief SELECTION.json] [--rule ID [--path ID] | --rule skip | --choice FILE] [--with-regression PROPOSAL_SHA256 ...]
  clinx draft --revise ID --brief SELECTION.json --reason TEXT --request ID
  The optional regression lookup sends the goal text to the selected team.
  clinx evaluate suggest "Goal" --project ID   Check eligible team suggestions
  clinx start ID --file GOAL.json --request ID
  clinx attention [--project ID] [--after CURSOR]
  clinx list [--filter all|mine|reported|incoming|unassigned|archive] [--after CURSOR]
  Use reported for active work with unresolved feedback you submitted. Use incoming for work you execute with open feedback.
  clinx show ID [--feedback ISSUE_ID]          Inspect current work or one historical retest
  clinx handoff WORK --as builder|reviewer     Read a scoped handoff without sending it
  clinx handoff WORK --as builder --issue ID  Prepare a repair note for one open report
  clinx history ID [--after SEQ]
  clinx receipt REQUEST_ID
  clinx prepare --from RESULT.json --request ID --reply ANSWER.json
  clinx prepare --from RESULT.json --request ID --deliver CANDIDATE.json
  clinx prepare --from RESULT.json --request ID --manual OBSERVATIONS.json
  clinx prepare --from RESULT.json --request ID --feedback ISSUE.json
  clinx prepare --from RESULT.json --request ID --close ISSUE_ID --event N --reason TEXT
  clinx prepare --from RESULT.json --request ID --review OPINIONS.json
  Offline preview only. Review the output of prepare --json before applying it.
  clinx apply --file COMMAND.json               Submit a command or reviewed proposal
  clinx manual --file RECORD.json               Submit a manual record or reviewed proposal
  clinx capture --file BUILD.json --root DIR [--return-to KEY [--save FILE]]
  clinx share --file SHARE.json [--approve DIGEST]  Review or share one local delivery
  clinx artifact help                          Send, revisit, save or withdraw a team delivery file
  clinx probe --file PLAN.json                  Preview a local consumer test
  clinx probe --file PLAN.json --approve DIGEST --request ID
  clinx deliver help                            Preview a bounded local delivery and repair plan
  clinx execution help                          Review or run an authorized action
  clinx device help                             Verify an Android test device
  clinx outcomes help                           Exercise final-state behavior
  clinx qualify help                            Freeze and verify independent evidence
  clinx evaluate help                           Compare outcomes across assignments

Operate a team project
  clinx ops help                            Recovery and data checks
  clinx team init --project ID --actor ID
  clinx team member --project ID --actor ID --epoch N --roles ROLE,ROLE [--work ID] [--expires UNIX_MS]
  clinx team impact --project ID --actor ID [--after CURSOR]
  Work grants require expiry. Project grants can expire for non-owners.
  clinx team revoke --project ID --actor ID --epoch N
  clinx team serve --project ID [--port N] [--artifacts]
  Members use CLINX_TEAM_ORIGIN, CLINX_TOKEN and --project ID for work commands.
  Operators use CLINX_DATABASE_URL for team storage and CLINX_TOKEN for role changes.
  Personal state defaults to ~/.clinx unless CLINX_HOME is set.
  Use --project ID for workspace operations and --json for structured output.
  Local HTTP is bound to loopback. Do not forward a personal session to other users.`;

const projectHelp = `Remember a personal project on this machine
  clinx project bind ID --root DIR [--root DIR ...] [--replace VERSION]
  clinx project list [--paths]
  clinx project forget ID --expect VERSION
Bind reads directory metadata and initializes a personal workspace. No project command runs.
Use clinx serve --project ID [--work ID] or clinx assess "Goal" --project ID to reopen.
Use the same --state DIR if set. The generated --binding version prevents opening another link by mistake.
Review the version in list before replacing or forgetting a link. Work and local notes stay on disk.
Paths are hidden unless you request --paths. Never share private paths or browser links.
Use --json for machine-readable output.`;
const patchHelp = `clinx patch bind --answer ANSWER.json --file LOGICAL_PATH LOCAL_FILE ... --json
  Check every old line at its stated position. Return a new answer with whole-file SHA-256 fingerprints. Review before sharing.
clinx patch check --work ID [--project ID] [--file LOGICAL_PATH LOCAL_FILE ...] [--json]
  Check the current answer twice. Only the normal work reads contact a selected team.
clinx patch check --from VIEW.json [--file LOGICAL_PATH LOCAL_FILE ...] [--json]
  Offline snapshot from show --json. Cannot establish freshness or access.
Repeat --file for each path in the diff. Supply a separate ordinary local file for each path.
Only a complete check of matching old lines and author fingerprints exits 0.
No original files are uploaded. Does not apply, run or accept a patch. See docs/work.md.`;
const groups = new Map([
  ['patch', patchHelp],
  ['project', projectHelp],
  ['artifact', artifactHelp],
  ['brief', briefHelp],
  ['context', contextHelp],
  ['deliver', deliveryHelp],
  ['device', deviceHelp],
  ['evaluate', evaluationHelp],
  ['execution', executionHelp],
  ['ops', operationsHelp],
  ['outcomes', outcomesHelp],
  ['qualify', qualificationHelp],
  ['skills', skillsHelp],
]);
const guidance = new Map([
  [
    'assess',
    `Describe the user-visible goal in quotes. Use --result to request an explanation, a text patch, or both in one reply. Use --limit to narrow a proposal. A limit does not grant authority to run or edit. Use --project for a remembered local project, repeat --root for explicit directories, or omit both to inspect the current directory. Static analysis runs no project commands.
Example
  clinx assess "Keep the filter on the next page" --root . --json
Use --session without --brief for a read-only note to review in the current conversation. No work is saved.
Review the suggested checks, unresolved questions and likely sources. If a trial is suggested, use clinx rehearse with its topic before choosing a rule. See docs/context.md.`,
  ],
  [
    'rehearse',
    `Compare the same actions under different rules. This reads no project or workspace and records no decision.
  clinx rehearse allocation --path expiry
  clinx rehearse filters --path clear --json
Allocation paths are reverse, expiry and cancel. Filter paths are page and clear.
Text shows one path. JSON includes every path unless --path selects one. Each option carries proposed checks across all paths. Actual behavior requires separate verification.`,
  ],
  [
    'capture',
    `Supply the build description in schemas/BuildInput.json format. Resolve source files, recipe, artifact and configuration under --root. Build first. This command hashes files and never runs the build.
  clinx capture --root . --file build.json --json
  clinx capture --root . --link api=../api --file build.json --json
For distinct linked projects, repeat --link NAME=DIR up to eleven times. Use @api/file for a linked input and plain relative paths for the main project. Include captured source from each project.
  clinx capture --root . --file build.json --return-to KEY --save result.json --json
Use the exact key from a developer handoff. The return file is an offline proposal. Use a new private filename. No work or team is contacted.
See docs/probes.md for a complete example. The candidate alone does not establish which version is running.`,
  ],
  [
    'probe',
    `Use schemas/Probe.json. Start the local application separately. Preview the plan first. Check the candidate, targets and browser actions before using the returned digest with a fresh request ID. Approved runs perform real requests and may change local data.
For a browser plan set CLINX_BROWSER_EXECUTABLE to the trusted browser executable. With expectedRequest, inspect the last interaction, query differences, response, visible result and loaded components in show. Use synthetic data and non-sensitive field names.
An approved run exits successfully when all its observations pass and apply, and the work is ready for review. See docs/probes.md.`,
  ],
  [
    'attention',
    'Read your current pending operations, rules, feedback and review assignments. An assignment does not establish readiness. Follow next until null, even after an empty page. Refresh after changes.',
  ],
  [
    'serve',
    'Use --project to reopen remembered directories. Use --work to open a specific local work item. A bare --root selects a unique complete binding. Only explicit roots can enable a profile. Use an authorized root. Anyone with the private link can use this workspace. Local execution requires an explicit reviewed profile. With --connect-site, choose a trusted local static page, a browser and a host program. With --check-api, opt in to observing a local GET endpoint with X-Build and X-Instance in two separate projects. Select a filter and a button, compare with --reference-site or correct the expected samples, and confirm both paths. To check which record opens, optionally select another local button on each path and verify the changed visible result. That extra click must not make requests. Use only non-sensitive, repeatable synthetic data. Opening the workspace starts neither program. Explicitly inspect the site in the UI to run its scripts in a fresh browser. Check the matched directory and visible controls before connecting. --site-config defaults to package.json. --editor is for command only. --save-profile writes a new file on confirmation. Each edit needs separate approval. See docs/delivery.md.',
  ],
  [
    'draft',
    `For a named local project use remembered directories or provide --root. Review the proposed goal before opening work. Omit the rule to leave a suggested decision pending. Pending decisions block automated delivery and acceptance.
  clinx draft "预约时段" --rule hold --path expiry --json
Use --rule only for a suggested topic. Choose instant, hold or queue for allocation and applied or live for filters. The first path is used unless specified.
Use --rule skip without --path only if this question does not apply to the goal.
Alternatively use --choice FILE with a RuleChoice JSON object. For a custom choice supply topic, path, option "custom" and a custom object with when, expect, protectWhen and protectExpect.
With --revise the JSON output is a proposed revision command. Check the current work, the selected excerpts and any retained old checks before using apply. Requesting a regression lookup sends your goal to the selected team. See docs/work.md.`,
  ],
  [
    'handoff',
    `Read the current work for the selected project. Use --project ID for a team. The audience changes the instructions, grants no permissions and sends no message. Check the output for private details before sharing.
Ordinary handoffs omit feedback text. Only --as builder --issue ID includes the selected unresolved report, conditions and reproduction steps when available. Find its ID in clinx show WORK --json. Recheck the latest work before using the note. A different version requires a fresh check. Ask for missing or withheld details before making changes.
  clinx handoff booking --as builder
  clinx handoff booking --as builder --issue REPORT_ID --project rooms
  clinx handoff booking --as reviewer --project rooms --json`,
  ],
  [
    'start',
    'Use schemas/Goal.json. Choose a new request ID. If the response is lost, query the original ID with clinx receipt.',
  ],
  [
    'apply',
    'For team delivery, use prepare --deliver with the manifest from capture, inspect it and use apply. The deliver subcommand is for personal execution. Use schemas/Command.json or schemas/PreparedCommand.json. Match the current sequence and retain the request ID for recovery. See docs/work.md.',
  ],
  [
    'manual',
    'Use a record command (schemas/Command.json) with items, or the reviewed output of prepare --manual. A single Observation belongs in items. Manual checks must refer to the observed candidate and window. See docs/work.md.',
  ],
  [
    'prepare',
    [
      'Start with the result of clinx show ID --json. Use --project ID on team work commands.',
      'This reads local files only. It never refreshes, signs or submits a decision.',
      'Choose one action. Use --json to save a proposal. Inspect its project, work, version and contents.',
      'Use --reply for a scoped explanation or a patch for review. Use schemas/Answer.json. Apply saves the text for all work readers, including history. No patch is applied or tested.',
      'For --deliver use the Candidate from capture. This submits a manifest only when applied. See clinx artifact help to transfer a file separately.',
      'For --manual supply one Observation or an array. Include the actual time and reference. In loaded use {id, artifact} for each verified component, with the SHA-256 of its consumed bytes. Use [] when no loaded identity is known.',
      'For --feedback supply a Ticket. For --close explicitly repeat the steps and check the event and observation before confirming.',
      'For --review supply an array of explicit opinions without cellEvidence. Include combination, check, stance and reason for each.',
      'After review, use clinx manual --file PROPOSAL.json for observations or clinx apply --file PROPOSAL.json otherwise.',
      'The workspace checks permissions, version and evidence at submission. See docs/work.md.',
    ].join('\n'),
  ],
  [
    'show',
    'Inspect a work item, or add --feedback ISSUE_ID for the exact historical retest. In JSON, ready means mandatory checks passed. Open reports and missing decisions can still prevent acceptance. Check accepted and action. Save a reviewed result with --json before using prepare.',
  ],
  [
    'share',
    'Use schemas/Share.json. Preview first. Approval sends the selected local delivery to the specified team. See docs/team.md.',
  ],
  [
    'team',
    'Use CLINX_DATABASE_URL for team storage. Keep CLINX_TOKEN private. Add --artifacts to team serve to allow file transfers. Check current roles and expiry before changes. See docs/team.md.',
  ],
]);
const operand = new Set(['assess', 'draft', 'start', 'show', 'handoff', 'history', 'receipt']);
const flag = (value?: string) => value === '-h' || value === '--help';
function topic(name: string) {
  const group = groups.get(name);
  if (group) return group;
  const syntax = help
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('clinx ' + name + ' ') || line === 'clinx ' + name);
  if (!syntax.length || !/^[a-z]+$/.test(name))
    throw new Fault('INPUT', 'Unknown help topic. See clinx help.');
  return [
    ...syntax,
    guidance.get(name) ?? 'Read the selected workspace. See docs/work.md.',
    'Use --json for machine-readable output.',
  ].join('\n');
}

/** Resolve help before touching state, project files, plans or remote clients. */
export function commandHelp(argv: string[]): string | undefined {
  // Normalize one wrapper selector only in this local view. Help must still
  // match the full remaining syntax. Dispatch keeps its original arguments.
  const project = argv.indexOf('--project');
  if (project >= 0 && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(argv[project + 1] ?? '')) {
    const clean = [...argv];
    clean.splice(project, 2);
    if (clean.length && !clean.includes('--project')) argv = clean;
  }
  const [name, action, option] = argv;
  if (!name) return help;
  const leading = name === 'help' || flag(name);
  if (leading && !action) return help;
  const explicit = flag(action) || (action === 'help' && !operand.has(name));
  const nested = flag(option) && (groups.has(name) || name === 'team');
  if (!leading && !explicit && !nested) {
    if (argv.some((v) => v === '--help'))
      throw new Fault('INPUT', 'Use clinx help COMMAND without execution arguments.');
    return undefined;
  }
  if (argv.length > (leading || nested ? 3 : 2))
    throw new Fault('INPUT', 'Use clinx help COMMAND without execution arguments.');
  const key = leading ? action! : name;
  const result = topic(key);
  const sub = leading ? option : nested ? action : undefined;
  if (
    sub &&
    (!(groups.has(key) || key === 'team') ||
      !/^[a-z][a-z0-9-]*$/.test(sub) ||
      !result.split(/[^a-z0-9-]+/).includes(sub))
  )
    throw new Fault('INPUT', 'Unknown action. See clinx help ' + key + '.');
  return result;
}
