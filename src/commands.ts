type Command = {
  usage: string;
  summary: string;
  options: string[];
  positionals: number;
  details: string;
  examples: string[];
};

export const commands: Record<string, Command> = {
  'team connect': {
    usage: 'team connect --file PATH [--apply --digest HASH]',
    summary: 'Preview and save one explicit local connection to a team',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input is {id,name,origin,credentialFile,allowLoopback?}. Preview authenticates the selected identity and returns its digest. Apply saves the exact connection and credential-file reference in the local workspace; no token is copied into project records or browser drafts. Existing identities are not overwritten. The connection grants no host execution authority.',
    examples: [
      'clinx team connect --file connection.json --json',
      'clinx team connect --file connection.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team connections': {
    usage: 'team connections',
    summary: 'List retained local team connections and record issues',
    options: [],
    positionals: 2,
    details:
      'Reads bounded local connection records without contacting the team service. A listed connection is not a current authentication or availability check.',
    examples: ['clinx team connections --json'],
  },
  'team work': {
    usage: 'team work CONNECTION [--limit N --after CURSOR]',
    summary: 'Read shared requirements, responsibility and pending feedback',
    options: ['limit', 'after'],
    positionals: 3,
    details:
      'Authenticates the saved connection and returns one bounded work page with responsibility and feedback projections. Use the returned cursor for another page. Reads do not claim work, adopt feedback or change local tasks.',
    examples: ['clinx team work CONNECTION_UUID --json'],
  },
  'team link': {
    usage: 'team link --file PATH [--apply --digest HASH]',
    summary: 'Preview and save an exact team-to-local task association',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input selects id, connectionId, requirementId, taskId and mode existing or create. Creating a task requires explicitly selected registered sources. Existing task content and original external references are preserved. The association records exact remote and local versions, grants no new execution scope and does not automatically claim responsibility.',
    examples: [
      'clinx team link --file association.json --json',
      'clinx team link --file association.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team links': {
    usage: 'team links [ID]',
    summary: 'List retained team associations for a workspace or local task',
    options: [],
    positionals: 3,
    details:
      'Reads bounded local records and reports damaged or truncated entries. Does not fetch remote state or treat an association as current responsibility.',
    examples: ['clinx team links change --json'],
  },
  'team candidate': {
    usage: 'team candidate --file PATH [--apply --digest HASH]',
    summary: 'Publish an exact local candidate as a team review reference',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input selects requestId, linkId, exact candidate id/digest/component, an optional exact observation, a reviewed URL and optional summary. Preview binds source, task, requirement version and authenticated member. Apply retains immutable intent before one POST. A lost response is unknown; status only queries the original request. No source or credential upload, URL fetch, deployment or acceptance is performed.',
    examples: [
      'clinx team candidate --file candidate-publication.json --json',
      'clinx team candidate --file candidate-publication.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team candidate-status': {
    usage: 'team candidate-status REQUEST',
    summary: 'Recover an original candidate publication without reposting',
    options: [],
    positionals: 3,
    details:
      'Reads the original publication and queries its exact target and request identity. A missing receipt remains unknown. Confirmed 0, rejected 1, unknown 2; the result never establishes business acceptance.',
    examples: ['clinx team candidate-status REQUEST_UUID --json'],
  },
  'team adopt-feedback': {
    usage: 'team adopt-feedback --file PATH [--apply --digest HASH]',
    summary: 'Adopt exact team feedback with its original actor and version',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input selects id, linkId, exact event id/digest and optional locale. Only actual feedback or a needs-work candidate decision can become local feedback. Preserves original team provenance and local version bindings. Exact native candidate lineage can prepare the existing continuation path; other reports prepare an ordinary feedback handoff. No native turn starts, and adoption never records a verified fix or acceptance.',
    examples: [
      'clinx team adopt-feedback --file adoption.json --json',
      'clinx team adopt-feedback --file adoption.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team feedback-status': {
    usage: 'team feedback-status ADOPTION',
    summary: 'Read or reconcile one retained local feedback adoption',
    options: [],
    positionals: 3,
    details:
      'Reads the immutable adoption identity and its exact feedback record. A partial write remains pending and does not authorize a replacement ID. Returns the original continuation or handoff selection without running it.',
    examples: ['clinx team feedback-status ADOPTION_UUID --json'],
  },
  'team act': {
    usage: 'team act --file PATH [--apply --digest HASH]',
    summary: 'Preview and record a responsibility or feedback-handling action',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input selects requestId, connectionId, requirementId, operation responsibility or feedback-handling, and operation data. Preview binds the exact aggregate version; apply retains intent before one POST. Handoff keeps the old owner until the target accepts. Handling statements never prove execution, stopping or business acceptance. Unknown results require original-request inspection, not replay.',
    examples: [
      'clinx team act --file team-action.json --json',
      'clinx team act --file team-action.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team action-status': {
    usage: 'team action-status REQUEST',
    summary: 'Inspect the receipt of an original team collaboration action',
    options: [],
    positionals: 3,
    details:
      'Queries only the retained target and request ID. Never resends the action. Confirmed 0, rejected 1, unknown 2; 404 is not proof the write did not happen.',
    examples: ['clinx team action-status REQUEST_UUID --json'],
  },
  'team share': {
    usage: 'team share ID --file PATH [--apply --digest HASH]',
    summary: 'Review and explicitly share one local task with a selected team',
    options: ['file', 'apply', 'digest'],
    positionals: 3,
    details:
      'Use --root for the local workspace. Input selects origin, credentialFile and a new requestId UUID, with optional requirementId, expectedRevision and reason. Defaults to a read-only preview of the exact current task title, outcome and acceptance text and the authenticated team/member identity. HTTPS is required except explicitly allowed loopback development. Apply requires the preview digest and retains the immutable request before posting. Project files, local paths, materials and credentials are not uploaded. An existing request is only queried for its original receipt and is never automatically posted again; 404 remains unknown. Shared acceptance text and member decisions do not prove local execution or business acceptance. Confirmed returns 0, rejected 1, unknown 2, input failure 3.',
    examples: [
      'clinx team share feature --file team-share.json --json',
      'clinx team share feature --file team-share.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team share-status': {
    usage: 'team share-status ID --file PATH',
    summary: 'Recover the receipt of an original local-to-team publication',
    options: ['file'],
    positionals: 3,
    details:
      'Reads the retained request and queries only its original target and request ID. Uses the explicitly selected credential file; a rotated credential for the same member and team can recover earlier requests. Does not require the current task or configuration to remain readable. A missing receipt does not authorize resubmission. No new requirement write is performed. Exit codes: confirmed 0, rejected 1, unknown 2, input or identity error 3.',
    examples: ['clinx team share-status feature --file team-share.json --json'],
  },
  'team updates': {
    usage: 'team updates ID --file PATH [--limit N --after CURSOR]',
    summary: 'Read shared requirement changes and member feedback along an original task binding',
    options: ['file', 'limit', 'after'],
    positionals: 3,
    details:
      'Uses a retained team-share request, the same destination and member, and the selected current credential. Returns the current shared requirement and one newest-first event page with authenticated member and exact requirement/candidate versions. Default limit is 20, maximum 50; pass nextAfter to --after for another page. Compares shared content with the original published snapshot without reading or changing the current local task. Changed bindings and inconsistent observations are rejected. This is a read-only external observation: it does not confirm the original publication receipt, accept local work, apply member decisions or grant host execution authority. No new POST or local record write occurs.',
    examples: [
      'clinx team updates feature --file team-share.json --json',
      'clinx team updates feature --file team-share.json --limit 20 --after RETURNED_CURSOR --json',
    ],
  },
  'team backup': {
    usage: 'team backup --to PATH',
    summary: 'Create a private consistent team-store backup in a new directory',
    options: ['to'],
    positionals: 2,
    details:
      '--root is the initialized UUID-namespaced private team directory. Captures selected team identity, workspace receipts, requirement history, team catalog transactions and contributions, and artifact records/blobs under one participating-writer lock or a PostgreSQL repeatable-read snapshot. Validates stored-domain links and bytes. Destination must not exist; no overwrite. PostgreSQL access requires the explicitly configured database. Private backup contains sensitive team data and credential digests. Maximum 4096 files and 256 MiB. Not encrypted. No automatic upload, deployment, or migration.',
    examples: ['clinx team backup --root ./private-team --to ./private-backup --json'],
  },
  'team backup-verify': {
    usage: 'team backup-verify',
    summary: 'Verify backup inventory, digests and stored-domain references',
    options: [],
    positionals: 2,
    details:
      '--root is the backup directory. Read-only exact verification; outputs only counts and manifest digest, not content or credentials. A digest is an integrity check, not a signature against same-account tampering.',
    examples: ['clinx team backup-verify --root ./private-backup --json'],
  },
  'team backup-restore': {
    usage: 'team backup-restore --to PATH --apply --digest HASH [--postgres]',
    summary: 'Restore an exactly reviewed private backup to a new team directory',
    options: ['to', 'apply', 'digest', 'postgres'],
    positionals: 2,
    details:
      '--root is the backup directory; use the exact team backup-verify digest. Never replaces an existing directory. --postgres restores into a fresh binding and an absent workspace in the configured PostgreSQL database, not into the original live authority. Preserves original team identity, credential digests/revocations, all original receipts and pending outcomes. Does not start a service or rotate credentials. Restore older snapshots only as an isolated recovery candidate: stale credentials and data may be present. Do not run two writable copies of one team identity.',
    examples: [
      'clinx team backup-restore --root ./private-backup --to ./recovery-candidate --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'team init': {
    usage: 'team init --file PATH',
    summary: 'Initialize a private data directory for optional team collaboration',
    options: ['file'],
    positionals: 2,
    details:
      'Use --root for a dedicated private directory and --file for {name}. Existing state and unrelated files are never replaced. Creates shared-record storage only: no listener, member credential, agent or project execution starts.',
    examples: ['clinx team init --root ./private-team --file team.json'],
  },
  'team database-init': {
    usage: 'team database-init --record UUID --file PATH',
    summary: 'Initialize an exact new PostgreSQL team authority',
    options: ['record', 'file'],
    positionals: 2,
    details:
      'Use a fresh private --root directory, an explicit new workspace UUID, {name} and CLINX_TEAM_DATABASE_URL. Installs the versioned team schema explicitly. Only the workspace/authority binding is stored locally. If the workspace already exists, inspect and attach it; never replace it. Does not start a service or grant execution permissions.',
    examples: [
      'clinx team database-init --root ./private-team --record WORKSPACE_UUID --file team.json',
    ],
  },
  'team database-attach': {
    usage: 'team database-attach --record UUID',
    summary: 'Bind a fresh service root to an existing PostgreSQL team authority',
    options: ['record'],
    positionals: 2,
    details:
      'Use the same configured database and exact original workspace UUID. Other service instances bind the same authority, not a copied file store. This local operator action does not create a member or expose a network listener. The connection URL stays in the environment.',
    examples: ['clinx team database-attach --root ./replica-team --record WORKSPACE_UUID'],
  },
  'team member-add': {
    usage: 'team member-add --file PATH [--to PATH]',
    summary: 'Issue an independent credential for one explicitly configured member',
    options: ['file', 'to'],
    positionals: 2,
    details:
      'Local administration by the team directory owner. Input is {id,name,role}; roles are maintainer, contributor, reviewer and viewer. Returns one new high-entropy credential; only its digest is stored in the service. With --to, writes an exclusive private credential file and returns member metadata instead of the secret. Protect that file and share it with the intended member through your existing secure channel. This does not send an invitation or establish SSO identity.',
    examples: [
      'clinx team member-add --root ./private-team --file member.json --to ./member-credential.json',
    ],
  },
  'team member-list': {
    usage: 'team member-list',
    summary: 'List configured member identities, roles and revocation state',
    options: [],
    positionals: 2,
    details:
      'Reads bounded member metadata from the private team directory. Credentials and their digests are never printed.',
    examples: ['clinx team member-list --root ./private-team --json'],
  },
  'team member-rotate': {
    usage: 'team member-rotate ID [--to PATH]',
    summary: 'Replace one member credential and invalidate its previous value',
    options: ['to'],
    positionals: 3,
    details:
      'Local directory-owner administration. The previous credential stops authenticating. The new credential is returned once or written to a new private --to file; existing output files are not overwritten. Business records and their original actors remain unchanged.',
    examples: [
      'clinx team member-rotate reviewer --root ./private-team --to ./replacement-credential.json',
    ],
  },
  'team member-revoke': {
    usage: 'team member-revoke ID',
    summary: 'Revoke one configured member credential',
    options: [],
    positionals: 3,
    details:
      'Local directory-owner administration. Subsequent authenticated requests and mutations are rejected for this member. Existing decisions remain historical records; revocation does not erase evidence or stop an external execution host.',
    examples: ['clinx team member-revoke reviewer --root ./private-team'],
  },
  'team serve': {
    usage: 'team serve [--port N] [--locale en|zh-CN] [--public-origin HTTPS_ORIGIN]',
    summary: 'Open the optional member-authenticated collaboration service',
    options: ['port', 'locale', 'public-origin'],
    positionals: 2,
    details:
      'Reads an initialized private --root directory and listens only on 127.0.0.1. Each member uses an independently issued credential. The service stores shared requirement revisions, candidate references, decisions and feedback; it never starts AI work, reads a developer checkout or grants execution permissions. --public-origin sets one exact HTTPS origin for an already configured TLS reverse proxy; it does not deploy a proxy or expose another network interface. Forwarded headers do not establish trust. Without it, this is local development access. Ctrl+C/SIGTERM closes this service while preserving its records.',
    examples: [
      'clinx team serve --root ./private-team --locale zh-CN',
      'clinx team serve --root ./private-team --port 4317 --public-origin https://team.example.invalid',
    ],
  },
  'workspace export': {
    usage: 'workspace export',
    summary: 'Export a reusable project definition without local source paths',
    options: [],
    positionals: 2,
    details:
      'Returns the current shared name, source identifiers and input scope, context references, and check definitions. Source paths and local task/history records are omitted. Commands and reference text retain their exact content: review them before sharing. Export does not execute checks, discover a host or prove readiness. Use --json to save a definition for another workbench.',
    examples: ['clinx workspace export --json'],
  },
  'workspace preview': {
    usage: 'workspace preview --file PATH',
    summary: 'Review a reusable definition with explicit local directory bindings',
    options: ['file'],
    positionals: 2,
    details:
      'Input contains definition, bindings [{source,path}], expectedConfigDigest (null only for missing configuration), and a reason. Requires exactly one explicit local binding per source. Resolves selected files and checks references without running commands. Preserves existing task source and check references; conflicting or implicit historical scope changes are refused. Returns a preview digest for an explicit apply.',
    examples: ['clinx workspace preview --file local-binding.json --json'],
  },
  'workspace apply': {
    usage: 'workspace apply --file PATH',
    summary: 'Apply the exact reviewed project definition and local bindings',
    options: ['file'],
    positionals: 2,
    details:
      'Input is the reviewed workspace preview input plus expectedPreviewDigest. Rechecks the current configuration, source inputs and task references under the existing write lock. Existing configuration history and user files are retained. This records project setup only; it does not run checks, start AI work, grant permissions or accept a result. After an uncertain response, inspect current configuration before preparing another write.',
    examples: ['clinx workspace apply --file reviewed-binding.json --json'],
  },
  workbench: {
    usage:
      'workbench [--locale en|zh-CN] [--port N] [--allow-checks] [--allow-host-setup] [--with-codex | --codex-socket PATH] [--allow-host-read --claude-sdk PATH]',
    summary: 'Open the local workbench with visual requirement and project editing',
    options: [
      'locale',
      'port',
      'allow-checks',
      'allow-host-setup',
      'with-codex',
      'codex-socket',
      'allow-host-read',
      'claude-sdk',
    ],
    positionals: 1,
    details:
      'Opens a loopback-only workspace UI, including first-time setup when configuration is absent. The product home uses Simplified Chinese. Use --locale en for English labels on /legacy and the task tools. This opt-in editing profile enables requirement, plan and scenario edits, feedback, team connections and collaboration writes, source setup/registration/relocation, check definitions and local observation attachments through their reviewed UI actions. Team actions use a separately selected member credential and never start AI work or expand native permissions. Default startup and page navigation do not write project files or execute commands. Existing configuration and user files are preserved. Project check execution remains disabled unless --allow-checks is supplied, and still requires explicit plan review in the UI. With --with-codex, explicitly start the installed Codex CLI from PATH in a private temporary directory and use its private Unix connection. This macOS/Linux adapter starts no session or turn and does not install, log in, choose models or override permissions. Native startup can update its own logs/cache. It is experimental; it is not proof of model access or production readiness. Stopping this workbench also terminates its owned Codex process group, which can interrupt native work; reconnect and inspect native history before continuing. It never restarts or replays work automatically. --with-codex and --codex-socket are mutually exclusive. Supplying --codex-socket PATH additionally enables session discovery, explicit session creation and reviewed work turns on that existing user-owned private endpoint; it does not launch a host, choose a model or expand native permissions. With --allow-host-setup, use the AI connection page to explicitly check and connect an existing private local endpoint, optionally allowing session creation; it never starts a host or changes native permissions. From the workbench AI connection page, an explicit Connect local Codex action can instead start this same private connection in place, preserving the current task and selectors. Page navigation starts nothing. This action enables explicit session creation and reviewed turns; no session or turn starts on connection. Connection attempt IDs are retained for status recovery and never replayed; stopping the workbench stops the process it started. This in-place startup capability is not enabled by review --allow-host-setup, which remains limited to existing endpoints. With --allow-host-read and --claude-sdk PATH, the terminal continuation page can explicitly read scoped Claude session metadata from the trusted installed SDK. It does not run Claude in the browser. You can also copy prepared context into your existing AI tool. This uses the same operation records, conflict checks and recovery as review; it is not a separate runtime or shared team service. Use review for a read-only default or individually selected capabilities. Keep the printed token URL private. Ctrl+C/SIGTERM stops the server and requests cancellation of its owned checks; externally managed native work is not automatically interrupted.',
    examples: [
      'clinx workbench --locale zh-CN',
      'clinx workbench --root ./workspace --allow-checks',
      'clinx workbench --codex-socket /absolute/private/host.sock',
    ],
  },
  review: {
    usage:
      'review [ID] [--receipt PATH --claim NAME] [--locale en|zh-CN] [--port N] [--allow-feedback] [--allow-team-writes] [--allow-task-writes] [--allow-checks] [--allow-workspace-setup] [--allow-source-relocation] [--allow-source-registration] [--allow-check-writes] [--allow-attachments] [--allow-host-read --claude-sdk PATH] [--allow-host-setup] [--allow-host-turns --codex-socket PATH] [--allow-host-create]',
    summary: 'Open a local interactive delivery review, with optional feedback writes',
    options: [
      'receipt',
      'claim',
      'locale',
      'port',
      'allow-feedback',
      'allow-team-writes',
      'allow-task-writes',
      'allow-checks',
      'allow-workspace-setup',
      'allow-source-relocation',
      'allow-source-registration',
      'allow-check-writes',
      'allow-attachments',
      'allow-host-read',
      'claude-sdk',
      'allow-host-setup',
      'allow-host-turns',
      'allow-host-create',
      'codex-socket',
    ],
    positionals: 2,
    details:
      'The product home uses Simplified Chinese. Use --locale en for English labels on /legacy and the task tools. Starts an explicit loopback-only review server and prints a private token URL. Without ID, browse paginated workspace tasks, then open a task to inspect delivery and feedback; no receipt is automatically selected. Workspace browsing works without configuration, but opening delivery requires its readable task and configuration. Receipts and claims require an explicit task ID. Defaults to read-only and an available port. --allow-feedback enables report creation and sequence-checked updates for the selected task, or for explicitly opened task pages when browsing a workspace; it never executes project commands, starts agents or grants approval. --allow-team-writes enables explicitly reviewed team connections, responsibility changes and candidate publication through the local team page. Importing a team task also requires --allow-task-writes; adopting team feedback also requires --allow-feedback. Team member roles and original execution permissions still apply. --allow-task-writes enables requirement creation in workspace mode and requirement/acceptance-plan/scenario revisions on selected task pages; changed task/configuration bindings are rejected. It does not enable feedback writes or project execution. --allow-checks independently enables explicit execution of reviewed task checks, with current-plan comparison, operation IDs, status and cancellation requests; commands inherit OS permissions and are not sandboxed. --allow-workspace-setup enables preview and first-time creation of an explicit source map in workspace mode; existing configuration is never replaced, and discovery never executes candidates. --allow-source-registration independently enables adding a source to an existing configuration after inspecting its selected files and rejecting duplicate IDs or directory aliases. It preserves existing checks, tasks and configuration history; historical tasks with implicit source scope must first record their explicit sources; registration never silently expands their scope. No commands are run. --allow-source-relocation independently enables reviewed location changes for existing source IDs in workspace mode, comparing selected inputs and preserving configuration history; it does not move files or execute commands. --allow-check-writes independently enables registration and revision of shared check definitions in workspace mode, with preview, configuration conflict checks and previous-byte history; it does not enable check execution. --allow-attachments independently enables preview and capture of explicitly selected local observation files for opened task pages, with input/byte comparison and a stable observation UUID for recovery. It does not enable feedback writes, execution or approval. --allow-host-setup separately permits the AI connection page to configure one existing private Unix endpoint after an explicit initialization check; no sessions or turns start during setup. The connection is retained only for this server session, and changing an existing binding requires a restart. --allow-host-read independently permits explicit bounded Codex session metadata reads, using a temporary native app-server without starting a turn. Startup may update native logs/cache; no project commands are requested. With --allow-host-read and --claude-sdk PATH, enable explicit Claude metadata reads through that trusted installed SDK directory. No browser can supply a package path. --allow-host-turns requires --codex-socket PATH and independently enables explicit browser continuation of an existing Codex session on that user-owned private Unix socket. Matching sessions are read directly from that endpoint without resumption. Attaching an unloaded session requires explicit selection; active sessions are rejected. Native settings and context must be previewed before submission, on a connection held for five minutes. Expired, disconnected or replaced previews require preparation again. Operation IDs are never replayed; unknown outcomes require native history inspection. Only single-request command/file approvals and non-secret questions are supported. Other clients are not locked and concurrent input can join a turn. Shutdown disconnects observation without automatically interrupting native turns. --allow-host-create additionally permits explicit creation of a session in the selected task directory on that same native endpoint. Native defaults and initialization hooks apply; no model, permissions or instructions are overridden and no work turn starts. Creation IDs are reserved before sending and never replayed. Confirmed pre-dispatch failures allow an explicit new attempt after current project/endpoint checks; uncertain results require native session inspection. Explicit selected receipts are reconciled on refresh. Keep the URL private; the token is retained only in tab session storage and authenticated requests. No telemetry, public hosting or multi-user identity is provided. Ctrl+C/SIGTERM closes the server, requests cancellation of owned checks and waits for their evidence and active record writes; forced termination can interrupt a write. This is a long-lived UI command, not a bounded verification check.',
    examples: [
      'clinx review --locale zh-CN',
      'clinx review --allow-feedback --locale zh-CN',
      'clinx review feature --locale zh-CN',
      'clinx review feature --receipt .clinx/runs/RUN/receipt.json --allow-feedback --locale zh-CN',
    ],
  },
  status: {
    usage: 'status [ID] [--limit N --after NAME]',
    summary: 'Summarize local setup and tasks without executing or selecting work',
    options: ['limit', 'after'],
    positionals: 2,
    details:
      'Works without initialization. No ID: returns up to 50 task summaries (maximum --limit 200); use nextAfter with --after for another page. With an ID: reads only that task and checks continuity; pagination is not used. Does not observe host discovery, remote approvals or acceptance. Exit zero means a snapshot was returned, not that all components are healthy; inspect issues, field diagnostics and per-task issues.',
    examples: ['clinx status', 'clinx status feature --json'],
  },
  delivery: {
    usage: 'delivery ID [--receipt PATH --claim NAME] [--to NEW.html --locale en|zh-CN]',
    summary:
      'Review the outcome, selected evidence, gaps and handoff; optionally export offline HTML',
    options: ['receipt', 'claim', 'to', 'locale'],
    positionals: 2,
    details:
      'Read-only unless --to creates a new HTML file; never executes checks. Requires configuration and a readable task. Without --receipt, no claim is assessed; with it, reconciles only that receipt and the selected claim (task default unless --claim is given). Errors reading a receipt are visible as an unassessed result. Exit zero means the view was returned, not acceptance; inspect delivery.receipt and obligations, or use reconcile for verdict exit codes. Observer assertions remain separate. --to is relative to invoking cwd; parent must exist, target must not exist. The offline snapshot contains task and observation text: review before sharing. --locale controls HTML labels only; original record text is preserved. No server, remote calls, upload or live refresh.',
    examples: [
      'clinx delivery feature',
      'clinx delivery feature --receipt .clinx/runs/RUN/receipt.json --to ./delivery.html --locale zh-CN',
      'clinx delivery feature --json',
    ],
  },
  metrics: {
    usage: 'metrics [ID] [--locale en|zh-CN]',
    summary: 'Report local understanding, operation, recovery and review observations',
    options: ['locale'],
    positionals: 2,
    details:
      'Read-only and local. Aggregates optional bounded usage events and, when an ID is selected, existing receipt, evidence and feedback metadata for that task. The workbench does not automatically produce usage events. Raw task text, paths, prompts, host/session IDs and user identities are never included. Missing durations are unknown, and the report does not infer acceptance, remote truth, causality or productivity gains. Index limits and issues remain visible. --locale controls fixed text labels; JSON keys are unchanged. No network requests or writes occur.',
    examples: ['clinx metrics', 'clinx metrics feature --json'],
  },
  'activity status': {
    usage: 'activity status [TASK]',
    summary: 'Inspect optional private observation coverage and exact resource revision facts',
    options: [],
    positionals: 3,
    details:
      'Reads the selected local ledger only. Adoption, native read classifications and reported retrospective assessments remain separate. No automatic collection, native call, network, acceptance or causal claim. Missing collection is unknown.',
    examples: ['clinx activity status --json', 'clinx activity status feature --json'],
  },
  'activity configure': {
    usage: 'activity configure --file PATH [--apply --digest HASH]',
    summary: 'Review explicit local collection consent and retention',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input {enabled,retentionDays?,purge?}; default retention is 30 days (1–365). Preview is read-only. Apply creates or updates the private SQLite ledger and removes expired payloads, or all captured payloads if purge=true. Opaque source receipts/cursors stay for deduplication. Never deletes original business or host records; no network.',
    examples: [
      'clinx activity configure --file activity.json --json',
      'clinx activity configure --file activity.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'activity capture': {
    usage: 'activity capture --file PATH [--apply --digest HASH]',
    summary: 'Capture one explicitly selected intact local resource or native observation',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input {taskId,kind,recordId}; kind is resource-decision, resource-review or native-skill-read. Requires enabled collection and exact original saved record. Apply atomically retains minimized facts and source cursor; original record retries never duplicate facts. Expired payloads are removed on capture; old source receipts remain. No raw task content, notes, prompts, command output, native session ID, host calls or upload.',
    examples: [
      'clinx activity capture --file observation.json --json',
      'clinx activity capture --file observation.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'example list': {
    usage: 'example list',
    summary: 'List bundled, public practice cases and their prerequisites',
    options: [],
    positionals: 2,
    details:
      'Read-only. These original synthetic cases illustrate specific boundaries, not a required language, domain or production scaffold.',
    examples: ['clinx example list'],
  },
  'example copy': {
    usage: 'example copy NAME --to NEW_DIRECTORY',
    summary: 'Copy a practice case into a new directory without executing it',
    options: ['to'],
    positionals: 3,
    details:
      '--to is relative to invoking cwd. Its parent must exist; the destination must not exist (including symlinks). Does not merge into a business repository, install dependencies or start services. A failed partial copy is retained for inspection.',
    examples: [
      'clinx example copy noticeboard --to ./noticeboard-demo',
      'clinx example copy reading-list --to ./reading-list-demo',
    ],
  },
  init: {
    usage: 'init [--agent codex|generic] [--apply]',
    summary: 'Preview or install the delivery and knowledge Skills and entry',
    options: ['agent', 'apply'],
    positionals: 1,
    details:
      'Defaults to a read-only preview and the recorded placement (generic for a new installation). --apply installs without replacing conflicting files. Records local file ownership in .clinx/install/state.json; does not generate configuration, project facts or tasks. Existing identical files remain user-owned. Run skill update for an already managed installation.',
    examples: ['clinx init --agent codex --apply', 'clinx init --root ../delivery --agent generic'],
  },
  'skill status': {
    usage: 'skill status',
    summary: 'Compare the recorded Skill installation with local and packaged files',
    options: [],
    positionals: 2,
    details:
      'Read-only. Reports installed/package versions, missing or modified files and available changes. Does not contact a registry, inspect host discovery or prove instruction precedence.',
    examples: ['clinx skill status', 'clinx skill status --json'],
  },
  'skill update': {
    usage: 'skill update [--apply]',
    summary: 'Preview or safely update files managed by clinx',
    options: ['apply'],
    positionals: 2,
    details:
      'Uses assets bundled with this CLI, without downloads. --apply updates only managed files whose current bytes match the recorded baseline or the new package. Conflicts abort the write. User-owned files are preserved. Replaced files and the installation record are backed up under .clinx/install/backups/.',
    examples: ['clinx skill update', 'clinx skill update --apply'],
  },
  'skill remove': {
    usage: 'skill remove [--apply]',
    summary: 'Preview or remove unchanged managed Skill files, keeping backups',
    options: ['apply'],
    positionals: 2,
    details:
      'Modified managed files block removal. Unmanaged files, configuration, tasks, logs and host instructions are never removed. Backups remain under .clinx/install/backups/. Does not uninstall the CLI or remove directories recursively.',
    examples: ['clinx skill remove', 'clinx skill remove --apply'],
  },
  'resource search': {
    usage:
      'resource search [TEXT] [--connection ID --type TYPE --project ID --tag TAG --limit N --after CURSOR]',
    summary: 'Find relevant local or explicitly connected team resources',
    options: ['connection', 'type', 'project', 'tag', 'limit', 'after'],
    positionals: 3,
    details:
      'Read-only search over active resource metadata and saved content. Omit connection for local resources. Filter by knowledge, skill, service or workspace-definition; project includes common resources. Default limit 20, maximum 50. Continue using the returned next cursor. Search does not install, adopt or authorize use of any resource.',
    examples: [
      'clinx resource search "API review" --type skill --json',
      'clinx resource search --connection CONNECTION_UUID --limit 20 --json',
    ],
  },
  'resource show': {
    usage: 'resource show ID [--connection ID]',
    summary: 'Read one precise resource and its current revision and digest',
    options: ['connection'],
    positionals: 3,
    details:
      'Reads the current resource from the local catalog or an explicitly saved team connection. JSON includes the complete saved bytes, including auxiliary Skill files. Text describes auxiliary files without dumping Base64. The source is untrusted material, not execution authority. No local write.',
    examples: ['clinx resource show RESOURCE_UUID --json'],
  },
  'resource snapshot': {
    usage: 'resource snapshot ID --digest HASH [--task ID --attachment PATH]',
    summary: 'Read the exact previously saved resource or one auxiliary file offline',
    options: ['digest', 'task', 'attachment'],
    positionals: 3,
    details:
      'Requires the saved snapshot ID and contentDigest, not the current resource digest. Reads validated historical local bytes without querying a team or fetching the newest version. An attachment selects an exact logical path in the snapshot, never an external file. Use --task to require an exact current non-excluded task reference and apply its context policy. JSON returns exact bytes and UTF-8 text when available. It does not write, install or execute any file, or establish current adoption or resource applicability.',
    examples: [
      'clinx resource snapshot SNAPSHOT_UUID --digest SAVED_CONTENT_DIGEST --json',
      'clinx resource snapshot SNAPSHOT_UUID --digest SAVED_CONTENT_DIGEST --attachment references/guide.md --json',
    ],
  },
  'resource capture': {
    usage: 'resource capture --file PATH --apply',
    summary: 'Save an exact, explicitly selected resource snapshot',
    options: ['file', 'apply'],
    positionals: 2,
    details:
      'Input is {id,resourceId,expectedRevision,expectedDigest,connectionId?,taskId?}. Requires --apply because this saves a private local snapshot. The exact read ID is idempotent; retain it before sending. A changed or archived source cannot be newly captured. No adoption, Skill installation or host execution.',
    examples: ['clinx resource capture --file resource-selection.json --apply --json'],
  },
  'resource adopt': {
    usage: 'resource adopt --file PATH [--apply --digest HASH]',
    summary: 'Preview or record a task-level resource adoption or exclusion',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input is {id,taskId,snapshotId,decision,useAs,reason}. Adopt/remove use a read-only preview and require --apply with its exact digest. Reject records the decision with --apply and no digest. Preserve the original decision ID and inspect resource decision after uncertain output. No Skill installation, execution or acceptance.',
    examples: [
      'clinx resource adopt --file resource-adoption.json --json',
      'clinx resource adopt --file resource-adoption.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource decision': {
    usage: 'resource decision ID',
    summary: 'Inspect an original resource adoption decision',
    options: [],
    positionals: 3,
    details:
      'Reads the original local decision identity and receipt. A saved result exits 0; an absent or unconfirmed result exits 2, not proof that no write occurred. Does not resubmit.',
    examples: ['clinx resource decision DECISION_UUID --json'],
  },
  'resource observation': {
    usage: 'resource observation ID --task TASK',
    summary: 'Inspect optional native Skill entry-read classification metadata',
    options: ['task'],
    positionals: 3,
    details:
      'Reads only the exact original local observation and binding; no native connection or conversation read. Completed-read counts are host-reported command classifications, not proof of model use, bytes read or effectiveness. Missing or zero observations never establish nonuse.',
    examples: ['clinx resource observation OPERATION_UUID --task change --json'],
  },
  'resource observation-remove': {
    usage: 'resource observation-remove ID --task TASK --apply --digest HASH',
    summary: 'Delete only the exact private optional Skill read observation',
    options: ['task', 'apply', 'digest'],
    positionals: 3,
    details:
      'Requires explicit apply and the exact current observation byte digest. Deletes only this local metadata sidecar, not task snapshots, native history, original request/result or output archives. Missing remains not-retained; never regenerates or replays a turn.',
    examples: [
      'clinx resource observation-remove OPERATION_UUID --task change --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource contribute': {
    usage: 'resource contribute --file PATH [--apply --digest HASH]',
    summary:
      'Review or submit an explicit team resource contribution from a saved local retrospective',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input {taskId,reviewId,reviewDigest,contribution:{id,resourceId,expectedRevision,expectedDigest,summary,content}}. Preview checks the exact historical team connection and current resource version. Apply sends only contribution, not the private retrospective, task, paths or evidence. Creates a proposal, not a published resource. Reuse original ID and reviewed digest; inspect contribution-status after unknown output. Requires the original active connection and explicit user review.',
    examples: [
      'clinx resource contribute --file contribution.json --json',
      'clinx resource contribute --file contribution.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource contribution-status': {
    usage: 'resource contribution-status ID',
    summary: 'Inspect the exact original team contribution and its decision',
    options: [],
    positionals: 3,
    details:
      'Reads the local reservation and exact remote proposal under the original connection. Does not submit or decide anything. Observed exits 0; absent or not-found exits 2. An unreachable or revoked connection is unknown, not an absent proposal.',
    examples: ['clinx resource contribution-status PROPOSAL_UUID --json'],
  },
  'resource reviews': {
    usage: 'resource reviews TASK',
    summary: 'Inspect local historical resource retrospectives',
    options: [],
    positionals: 3,
    details:
      'Lists private, explicitly reported use and assessments for the selected task, without inferring actual native invocation or causal improvement. Bounded to 30 returned reviews.',
    examples: ['clinx resource reviews change --json'],
  },
  'resource review-evidence': {
    usage: 'resource review-evidence TASK',
    summary: 'Inspect eligible exact local task receipt metadata',
    options: [],
    positionals: 3,
    details:
      'Select the exact runId and receiptDigest for an optional retrospective reference. Recorded check outcomes are not proof of resource use, artifact integrity, current applicability or causality. Respects context exclusions.',
    examples: ['clinx resource review-evidence change --json'],
  },
  'resource review-show': {
    usage: 'resource review-show ID --task TASK',
    summary: 'Inspect the original resource retrospective receipt',
    options: ['task'],
    positionals: 3,
    details:
      'Read the exact immutable local record and digest. Does not check current source availability, execute anything or write.',
    examples: ['clinx resource review-show REVIEW_UUID --task change --json'],
  },
  'resource review': {
    usage: 'resource review --file PATH [--apply --digest HASH]',
    summary: 'Preview or record an explicit retrospective of an adopted resource',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input {id,taskId,snapshotId,contentDigest,reportedUse,assessment,note,improvement?,evidence?:{runId,receiptDigest}}. Use used/not-used/unknown and helpful/needs-improvement/unknown; a non-used resource cannot have an effect assessment. Preview is read-only; apply saves a private reported observation, not an attested invocation or productivity gain. Preserve the original ID and digest.',
    examples: [
      'clinx resource review --file review.json --json',
      'clinx resource review --file review.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource improve': {
    usage: 'resource improve --file PATH [--apply --digest HASH]',
    summary: 'Review or publish an explicit local resource improvement from a saved retrospective',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input {requestId,taskId,reviewId,reviewDigest,resourceId,expectedRevision,expectedDigest,content}. Only active manually maintained local knowledge or Skill; Git and remote team sources stay with their owners. Compare the original, current and proposed body. Apply uses the existing catalog transaction, not automatic learning publication, installation or execution. Inspect resource request after uncertain response.',
    examples: [
      'clinx resource improve --file improvement.json --json',
      'clinx resource improve --file improvement.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource collection': {
    usage: 'resource collection --file PATH',
    summary: 'Resolve the exact collection and available member versions',
    options: ['file'],
    positionals: 2,
    details:
      'Input is {connectionId,collectionId,expectedRevision,expectedDigest}. Lists exact member identities and intended uses without saving or installing. Unavailable members remain explicit. A connected collection uses its own catalog only.',
    examples: ['clinx resource collection --file collection.json --json'],
  },
  'resource collection-use': {
    usage: 'resource collection-use --file PATH [--apply --digest HASH]',
    summary: 'Preview or atomically adopt explicitly selected collection members into a task',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input is {id,taskId,selection,members:[{snapshotId,resourceId,expectedRevision,expectedDigest,useAs}],reason}. Selection is the exact collection identity. Members must be a distinct subset of the resolved active resources. Preview is read-only. Apply requires the reviewed digest, captures exact snapshots, and updates the task in one revision; partial reads are not adopted. Preserve the operation ID and input; inspect collection-status after uncertain output. No installation or execution.',
    examples: [
      'clinx resource collection-use --file selected-members.json --json',
      'clinx resource collection-use --file selected-members.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource collection-status': {
    usage: 'resource collection-status ID',
    summary: 'Inspect the original collection adoption outcome',
    options: [],
    positionals: 3,
    details:
      'Reads the original journal and receipt, never resubmits. Saved exits 0; absent or unconfirmed exits 2. A retained operation may require exact retry or manual inspection if the task changed.',
    examples: ['clinx resource collection-status OPERATION_UUID --json'],
  },
  'resource import-git': {
    usage: 'resource import-git --file PATH [--apply --digest HASH]',
    summary: 'Preview or save a complete Skill from an exact local Git commit',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input is {requestId,repository,commit,path,title?,url?,target?}; repository is an absolute regular local checkout, commit is a full object ID, path is a repository-relative package directory or ".". Refresh an existing Git Skill with target {resourceId,expectedRevision,expectedDigest}. Preview reads only committed local objects. Apply requires its exact preview digest; source and prior revision are rechecked, and the same durable request is recovered without reimport. No Git fetch, checkout, hooks, installation, publication or execution. Review all source files and distribution rights before apply.',
    examples: [
      'clinx resource import-git --file git-skill-selection.json --json',
      'clinx resource import-git --file git-skill-selection.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource catalog-migrate': {
    usage: 'resource catalog-migrate [--apply --digest HASH]',
    summary: 'Review and explicitly activate transactional local project and resource storage',
    options: ['apply', 'digest'],
    positionals: 2,
    details:
      'Stop all other clinx processes for this workspace and back up its private catalog first. Preview checks original local catalog history and returns an exact digest. Apply migrates the complete local project/resource catalog and retained requests into SQLite without changing team storage or task files. Original JSON is retained for audit, not as a second writer. Resume an interrupted migration or recover a SQLite rollback journal with the original digest; do not delete the migration marker or use older clients.',
    examples: [
      'clinx resource catalog-migrate --json',
      'clinx resource catalog-migrate --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'resource request': {
    usage: 'resource request ID',
    summary: 'Inspect the original local catalog mutation receipt',
    options: [],
    positionals: 3,
    details:
      'Read the saved request by its original ID. Committed returns 0, reserved but not committed returns 2. An absent or unreadable request does not establish that no operation occurred; preserve the original identity. Does not import, publish, install or execute.',
    examples: ['clinx resource request REQUEST_UUID --json'],
  },
  'resource project': {
    usage: 'resource project --file PATH [--apply --digest HASH]',
    summary: 'Preview or explicitly project an exact catalog Skill into this workspace',
    options: ['file', 'apply', 'digest'],
    positionals: 2,
    details:
      'Input is {connectionId,resourceId,revision,digest}; connectionId is null for local. Requires the exact reviewed preview digest to write. The installer checks current source, workspace, ownership and actual output, retaining a private recovery journal. No global installation, host discovery, loading or script execution. Inspect skill managed after an uncertain result.',
    examples: [
      'clinx resource project --file skill-selection.json --json',
      'clinx resource project --file skill-selection.json --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'skill discover': {
    usage: 'skill discover NAME --codex-socket PATH',
    summary: 'Observe whether an exact managed Skill is discoverable by an existing native host',
    options: ['codex-socket'],
    positionals: 3,
    details:
      'Read-only native skills/list with forceReload for the selected workspace. Requires verified local files and an explicitly selected private socket. Returns discovered, disabled, not-found, ambiguous or unknown. Does not start a host, read unrelated Skill contents, change configuration or run a turn. Discovery is not proof of session use. Discovered exits 0, other observations 2, input or local verification failure 3.',
    examples: ['clinx skill discover example-skill --codex-socket /path/to/host.sock --json'],
  },
  'skill managed': {
    usage: 'skill managed',
    summary: 'Inspect actual managed catalog Skill files and interrupted operations',
    options: [],
    positionals: 2,
    details:
      'Reads the local ownership and recovery records, checks actual bytes and reports verified, missing, pending or conflict. Does not require an active remote source. Does not inspect host discovery or execute Skills.',
    examples: ['clinx skill managed --json'],
  },
  'skill manage': {
    usage: 'skill manage NAME --action remove|rollback|finalize [--apply --digest HASH]',
    summary: 'Preview or explicitly remove or recover one managed resource Skill',
    options: ['action', 'apply', 'digest'],
    positionals: 3,
    details:
      'Read-only preview by default; apply requires the exact reviewed digest. Remove preserves unowned content and task history. Rollback restores the recorded before-image; finalize only records exact already-completed output. Requires no remote provider. Conflicts block writes; inspect any confirmed stale writer lock separately.',
    examples: [
      'clinx skill manage example-skill --action remove --json',
      'clinx skill manage example-skill --action rollback --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  resources: {
    usage: 'resources',
    summary: 'Locate the installed Skills, templates, examples, schemas and guides',
    options: [],
    positionals: 1,
    details:
      'Prints paths in this CLI installation. No checkout, shell wrapper, downloads or writes. Treat templates as drafting aids, not verified project configuration.',
    examples: ['clinx resources', 'clinx resources --json'],
  },
  inspect: {
    usage: 'inspect',
    summary: 'Find local command and documentation candidates without executing them',
    options: [],
    positionals: 1,
    details:
      'Works without initialization or configuration. Reads configured sources or discovers bounded Git-marker candidates below the selected root. Discovered roots are not connected projects. Does not search parents, follow links, execute scripts, install tools or establish runtime readiness. Review source identity, definitions and effects before execution.',
    examples: ['clinx inspect', 'clinx inspect --root ../service --json'],
  },
  'task add': {
    usage: 'task add --file PATH',
    summary: 'Validate and save a task agreement without replacing an existing task',
    options: ['file'],
    positionals: 2,
    details:
      'Requires reviewed clinx.config.json and a complete agreement. For continuity alone, omit defaultClaim, claims and obligations together; add them together when verification is needed. --file is relative to the invoking cwd, not --root; use --file - for piped JSON (8 MiB maximum). The agent prepares the agreement from the PRD and engineering facts; the user need not fill a JSON form. See resources for task schema and templates.',
    examples: [
      'clinx task add --file contract.json',
      'clinx task add --file - --json < contract.json',
    ],
  },
  'task handoff': {
    usage:
      'task handoff ID [--focus discover|contract|build|verify|learn] [--purpose work-items|investigate|requirement] [--investigation JSON] [--investigation-previous JSON] [--requirement-investigation JSON] [--feedback REPORT --feedback-selection JSON] [--scenario SCENARIO] [--verification JSON] [--work-item JSON] [--locale en|zh-CN]',
    summary: 'Prepare a read-only continuation for the existing agent and actual projects',
    options: [
      'focus',
      'purpose',
      'investigation',
      'investigation-previous',
      'requirement-investigation',
      'feedback',
      'feedback-selection',
      'scenario',
      'verification',
      'work-item',
      'locale',
    ],
    positionals: 3,
    details:
      'Returns Markdown by default, metadata and markdown with --json. --purpose requirement requests a source-bound requirement proposal at contract focus; it does not save declarations, implement code or change permissions. --purpose investigate requires --investigation JSON {id,digest}, pins an immutable original question set at discover focus and asks the agent to investigate current original material and code before asking the user. Optional --investigation-previous JSON {operation,reportDigest} carries one explicitly selected, intact earlier report for the same question set; it is checked by exact operation and digest, never inferred by time, and remains historical evidence rather than current fact or acceptance. It excludes feedback/scenario/verification/work-item selections and forbids implementation, deployment, task/progress edits and verification commands as a work instruction, not a sandbox. It requires a single bounded clinx-investigation report covering all original questions with local hashed citations, recommendations for actual decisions and explicit access or follow-up gaps. --purpose work-items prepares a task-level AI proposal prompt at contract focus with a bounded clinx-work-items JSON output contract. It forbids other feedback/scenario/verification/work-item selections and asks the agent to inspect original requirements/projects without editing or executing checks. It does not run AI, save a declaration or change native permissions. Optional --work-item JSON pins {id,declarationDigest}, declared work sources and current dependency records; it does not narrow a verification claim or establish environment readiness. Optional --verification JSON carries the exact reviewed {receipt, claim, digest}; all three fields are required, receipt bytes and task ownership are rechecked, and changes require returning to results. This adds diagnostic context, never execution authority. Optional --scenario SCENARIO retains that declared path, associated observation/feedback locators and mapped check IDs without selecting a passing record or granting authority. Optional --feedback-selection JSON {sequence,digest} with --feedback REPORT pins the exact latest event bytes already inspected; changed history requires inspecting and selecting again. Without it, --feedback retains its legacy latest-report behavior. Optional --feedback REPORT reads the selected report and latest update, binds its history and current reference inspection, and includes original locators even when inline context is omitted. Selection changes no status or authority. Includes current task, declared sources and resolved locations, relevant reference index, checkpoint, input changes and bounded evidence/feedback indexes. Requires readable configuration and task; unavailable source/context bindings remain explicit. Detects changes during preparation and limits inline context to 128 KiB, otherwise returning locators. No agent dispatch, command execution, state mutation or additional authority. Focus does not override task mode. Re-read original records on the receiving host; local matching is not remote truth.',
    examples: [
      'clinx task handoff feature --locale zh-CN',
      'clinx task handoff feature --focus build --json',
    ],
  },
  'task continue': {
    usage:
      'task continue ID --host codex|claude --session UUID [--source SOURCE --record UUID --digest SHA256 --launch-digest HASH --focus PHASE --purpose work-items|investigate|requirement --investigation JSON --investigation-previous JSON --requirement-investigation JSON --feedback REPORT --feedback-selection JSON --scenario SCENARIO --verification JSON --work-item JSON --locale en|zh-CN --run]',
    summary: 'Prepare or explicitly resume an existing native agent session in your terminal',
    options: [
      'host',
      'session',
      'source',
      'record',
      'digest',
      'launch-digest',
      'focus',
      'purpose',
      'investigation',
      'investigation-previous',
      'requirement-investigation',
      'feedback',
      'feedback-selection',
      'scenario',
      'verification',
      'work-item',
      'locale',
      'run',
    ],
    positionals: 3,
    details:
      'Default is a read-only preview with a fresh operation ID and reviewed continuation digest. --purpose requirement requests a source-bound requirement proposal at contract focus without task changes or implementation. --purpose investigate requires --investigation JSON {id,digest} and preserves that exact original input through preview and explicit launch at discover focus. Optional --investigation-previous JSON {operation,reportDigest} carries one explicitly selected completed report for the same question set; the archive is checked by exact identity and digest and is never selected by “latest” ordering. It requests investigation only, with no implementation, deployment, task/progress edits or verification commands; native permissions remain unchanged. --purpose work-items preserves a task-level proposal request at contract focus through preview and explicit launch; it excludes other context selections. The agent is instructed to propose only, with no project edits, checks or declaration saves. Native permissions remain unchanged; this is not an enforced sandbox. Optional --work-item JSON pins {id,declarationDigest} through the original request. The selected source must belong to that item; build preparation requires readable inputs and available declared dependencies. Investigation remains possible while dependencies wait. Work-item handoff is a local statement, not acceptance. Optional --verification JSON carries the exact reviewed {receipt, claim, digest}; all three fields are required, receipt bytes and task ownership are rechecked, and changes require returning to results. This adds diagnostic context, never execution authority. Optional --scenario SCENARIO keeps the selected consumer path through preview and launch; task changes require a new preview. Optional --feedback-selection JSON {sequence,digest} with --feedback REPORT pins the exact latest event bytes already inspected through preparation and launch; changed history requires inspecting and selecting again. Without it, --feedback retains its legacy latest-report behavior. Optional --feedback REPORT preserves the selected problem and binds it through preparation and launch; changed feedback requires a new preview. --run requires --record, --digest, --launch-digest and an interactive macOS/Linux terminal; --json is not allowed with --run. Starts the selected native CLI from PATH without a shell, model or permission overrides. Native hooks, tools and authentication remain host-owned. Records a launch reservation and continuation before starting; any existing operation, including unknown or failed, is never replayed. Different operation IDs/native clients are not coordinated. Inspect native session identity and effects before running; clinx does not validate session ownership/activity or convert process exit to acceptance.',
    examples: [
      'clinx task continue feature --host codex --session 12345678-1234-4234-8234-123456789abc --json',
    ],
  },
  'task sessions': {
    usage:
      'task sessions ID --host codex|claude [--source SOURCE --after CURSOR --claude-sdk PATH]',
    summary: 'Read one bounded page of native session metadata for a task directory',
    options: ['host', 'source', 'after', 'claude-sdk'],
    positionals: 3,
    details:
      'Starts a temporary Codex app-server from PATH and queries at most 25 sessions for the workspace or an explicitly declared task source. 15 second response deadline, 4 MiB stdout and 64 KiB diagnostic budgets; rejects mismatched directories and changed task/source bindings. No thread or turn is started or resumed. Native startup may write logs/cache. Returned states belong to this reader, not every other client; notLoaded/idle is not proof of inactivity or readiness. Claude uses the explicitly selected trusted installed Claude Agent SDK package directory with --claude-sdk. It calls only listSessions with exact directory, bounded pages, no worktree or programmatic sessions; missing cwd is omitted and activity is unknown. No prompt summaries or messages are exported. The SDK is trusted local code, not a sandbox; no SDK installation or model request is made. Use the explicit returned cursor for another page.',
    examples: ['clinx task sessions feature --host codex --json'],
  },
  'task host-operation': {
    usage: 'task host-operation ID --record UUID',
    summary: 'Inspect a native session launch reservation and recorded process exit',
    options: ['record'],
    positionals: 3,
    details:
      'Read-only inspection works without workspace configuration. A missing terminal result is unknown, even if another process may still be active. Checks request/result identity and archived continuation bytes. Does not read native session history, infer host liveness, retry, or prove delivery.',
    examples: [
      'clinx task host-operation feature --record 12345678-1234-4234-8234-123456789abc --json',
    ],
  },
  'task list': {
    usage: 'task list [--limit N --after NAME]',
    summary: 'List task agreements, handoffs and record issues',
    options: ['limit', 'after'],
    positionals: 2,
    details:
      'Works without configuration. Returns {tasks, nextAfter}: compact summaries, not full handoff text. Default limit 50, maximum 200; a 256 KiB content budget can shorten a page. Pass nextAfter as --after to continue in lexical ID order. Concurrent edits are not a snapshot. Use task show or context for a known task. Never selects work or validates current evidence.',
    examples: ['clinx task list', 'clinx task list --root ../delivery --json'],
  },
  'task show': {
    usage: 'task show ID [--limit N --after NAME]',
    summary:
      'Read a task agreement, revisions and latest handoff without validating current inputs',
    options: ['limit', 'after'],
    positionals: 3,
    details:
      'Works without configuration or available source directories. Returns the current contract, latest checkpoint and one page of revisions in lexical filename order (default 50, maximum 200, 256 KiB revision budget). Use nextAfter with --after for more. Damaged or oversized revisions are reported individually; inspect the named saved file when needed. Does not assess evidence applicability or execute commands.',
    examples: ['clinx task show feature', 'clinx task show feature --json'],
  },
  'task revise': {
    usage: 'task revise ID --file PATH --reason TEXT',
    summary: 'Preserve the old agreement and apply an explicit replacement',
    options: ['file', 'reason'],
    positionals: 3,
    details:
      'Requires a complete replacement contract with the same ID and a nonblank reason. --file accepts an invoking-cwd-relative file or - for piped JSON. Preserves the old contract; does not roll back code or replay commands. Changed bindings require evidence reconciliation.',
    examples: ['clinx task revise feature --file contract.json --reason "Approved scope change"'],
  },
  'task revision-recover': {
    usage: 'task revision-recover ID [--apply --digest HASH]',
    summary:
      'Inspect or explicitly close an interrupted local agreement transaction without replay',
    options: ['apply', 'digest'],
    positionals: 3,
    details:
      'Read-only preview binds the exact retained transaction, observed contract and archive. Apply with the reviewed digest closes that observation and retains a receipt; it never writes the contract or replays a decision. A missing or changed original is not proof of a successful replacement. Damaged archives require local inspection. If a crashed writer left the workspace lock, confirm its owner is gone before removing only that lock.',
    examples: [
      'clinx task revision-recover feature --json',
      'clinx task revision-recover feature --apply --digest REVIEWED_DIGEST --json',
    ],
  },
  'task revision-receipt': {
    usage: 'task revision-receipt ID --record REVISION',
    summary: 'Read one exact historical agreement transaction receipt',
    options: ['record'],
    positionals: 3,
    details:
      'Returns only an immutable local observation of the original contract and revision archive at closure, not current agreement validity, execution or acceptance. Older revisions may have no such receipt. Does not replay or write.',
    examples: ['clinx task revision-receipt feature --record REVISION --json'],
  },
  'task checkpoint': {
    usage: 'task checkpoint ID --file PATH',
    summary: 'Save an input-bound handoff note, not proof of completion',
    options: ['file'],
    positionals: 3,
    details:
      'The note contains focus, state, summary and next; blocked state also needs concrete blockers. --file is relative to invoking cwd, or - for piped JSON. Existing handoffs are preserved. Inspect previousCheckpointIssues if the last record was damaged.',
    examples: ['clinx task checkpoint feature --file note.json'],
  },
  'candidate producer': {
    usage: 'candidate producer ID (--record UUID | --delivery UUID [--turn TURN_ID])',
    summary: 'Read an exact work or native goal identity for candidate registration',
    options: ['record', 'delivery', 'turn'],
    positionals: 3,
    details:
      'Use --record for one confirmed original work request, or --delivery for a native goal. With --delivery, --turn selects an exact retained native turn; without it, exactly one observed in-progress turn must exist. No latest-turn selection is inferred. Original request, goal and turn digests remain distinct. This local read runs no commands, creates no archive and grants no authority.',
    examples: [
      'clinx candidate producer feature --record UUID --json',
      'clinx candidate producer feature --delivery UUID --json',
      'clinx candidate producer feature --delivery UUID --turn TURN_ID --json',
    ],
  },
  'candidate add': {
    usage: 'candidate add ID --file PATH',
    summary: 'Archive an exact experience candidate and its local originals',
    options: ['file'],
    positionals: 3,
    details:
      'Agent-prepared JSON declares components, build inputs, artifacts, entries and an exact work request, native goal turn, or explicit external producer. Requires no acceptance conditions. Captured current inputs are separate from declared build inputs. No build, deployment, remote read or acceptance. Same ID is idempotent only for identical input and an intact archive; inspect unknown writes with candidate list --record.',
    examples: ['clinx candidate add feature --file candidate.json --json'],
  },
  'candidate list': {
    usage: 'candidate list ID [--record UUID] [--limit N]',
    summary: 'Read local candidate archives without choosing a current result',
    options: ['record', 'limit'],
    positionals: 3,
    details:
      'An exact --record inspects the saved archive and originals. The bounded index never selects a candidate by recency. Reading executes no command and makes no network request.',
    examples: ['clinx candidate list feature --json'],
  },
  'candidate observe': {
    usage: 'candidate observe ID --file PATH',
    summary: 'Archive existing HTTP captures for an exact candidate',
    options: ['file'],
    positionals: 3,
    details:
      'Imports bounded local captures and derives recorded version relations from their bytes and explicit selectors. Does not fetch, deploy or run commands. Captures are locally supplied, not platform attestation; matching captures do not establish acceptance or lasting availability.',
    examples: ['clinx candidate observe feature --file capture-input.json --json'],
  },
  'candidate observations': {
    usage: 'candidate observations ID [--record UUID] [--limit N]',
    summary: 'Read captured runtime relations and their freshness',
    options: ['record', 'limit'],
    positionals: 3,
    details:
      'Only reads local immutable observation archives. Expired or incomplete captures cannot establish a current match. An index is not an automatic selection of the latest runtime.',
    examples: ['clinx candidate observations feature --json'],
  },
  'evidence attach': {
    usage: 'evidence attach ID --file PATH',
    summary: 'Archive reviewed local observation artifacts without approving claims',
    options: ['file'],
    positionals: 3,
    details:
      'Input JSON describes obligations, observer, UTC observation time, target, outcome, summary and artifacts. --file is relative to invoking cwd, or - for piped JSON. Artifact paths are relative to the named source or workspace. Redact secrets first. Limits: 8 regular files, 8 MiB each, 16 MiB total. Does not satisfy external obligations.',
    examples: ['clinx evidence attach feature --file observation.json'],
  },
  'feedback add': {
    usage: 'feedback add ID --file PATH',
    summary: 'Retain a reproducible consumer report on its original task',
    options: ['file'],
    positionals: 3,
    details:
      'The agent prepares report JSON: stable feedback id, title, reportedAt, reporter, target identity/revision, expected/actual behavior, steps and optional scenario, observedTaskDigest and saved evidence references. --file is invoking-cwd-relative or - for piped JSON. Current inputs are captured separately from reported target identity. Repeating the same ID and normalized report returns the existing record; different content never overwrites it. No commands, notifications or agent dispatch.',
    examples: [
      'clinx feedback add feature --file report.json',
      'clinx feedback add feature --file - --json < report.json',
    ],
  },
  'feedback update': {
    usage: 'feedback update ID --record NAME --file PATH',
    summary: 'Append an input-bound feedback update without overwriting history',
    options: ['record', 'file'],
    positionals: 3,
    details:
      'Requires expectedSequence, state, actor and summary; active states also require next. States: open, investigating, awaiting-verification, resolved, dismissed. A recorded resolution requires current passing receipt or intact/current passing observation references; semantic relevance and remote truth still need review. Does not change claim verdicts or grant approval. Conflicting sequences fail; an identical retry of the immediately preceding update returns the existing event. History is limited to 256 events, 64 KiB per event and 4 MiB total.',
    examples: ['clinx feedback update feature --record save-error --file update.json'],
  },
  'feedback handoff': {
    usage: 'feedback handoff ID --record NAME [--locale en|zh-CN]',
    summary: 'Prepare a read-only continuation request for the original task and report',
    options: ['record', 'locale'],
    positionals: 3,
    details:
      'Returns Markdown by default or metadata and markdown with --json. Inspects the selected feedback history, latest references and local binding, and includes read-only argv for restoring current records. Requires an intact report; unavailable task/configuration appears as an issue. It does not dispatch an agent, write files, execute project commands, change feedback or grant authority. Includes the original report and latest update, not a complete history. Context above 128 KiB becomes an explicit locator-only handoff. Locale controls fixed prose; original record text stays unchanged. Review private content before copying to another host.',
    examples: [
      'clinx feedback handoff feature --record save-error --locale zh-CN',
      'clinx feedback handoff feature --record save-error --json',
    ],
  },
  'feedback list': {
    usage: 'feedback list ID [--record NAME]',
    summary:
      'Find task feedback or inspect one complete history and its latest evidence references',
    options: ['record'],
    positionals: 3,
    details:
      'Without --record, returns a bounded metadata index (up to 64 reports and 256 KiB), without validating history, artifacts or current inputs. With --record, checks the complete bounded hash-linked history, current local binding and the latest event references. Source/configuration unavailability does not hide readable history. Recorded states and consistent hashes are not verified resolution or attestation; inspect issues, reviewRequired and reference results. No writes or execution.',
    examples: [
      'clinx feedback list feature --json',
      'clinx feedback list feature --record save-error --json',
    ],
  },
  'evidence list': {
    usage: 'evidence list ID [--record UUID]',
    summary: 'Inspect saved attachment integrity and local binding',
    options: ['record'],
    positionals: 3,
    details:
      'Saved attachments remain readable without valid configuration, a current task contract or source access; unavailable bindings are unknown. Does not validate remote state or approvals. Listing exit zero does not assert that records are intact or current. Read integrity, localBinding and limitations for each record.',
    examples: ['clinx evidence list feature --json'],
  },
  context: {
    usage: 'context ID [--focus discover|contract|build|verify|learn]',
    summary: 'Restore a selected task, handoff, drift and relevant reference index',
    options: ['focus'],
    positionals: 2,
    details:
      'Requires configuration but preserves readable history when source inputs are unavailable. Includes bounded observation metadata (64 entries, 64 KiB per record, 256 KiB total); artifacts and applicability are not checked. Use evidence list to inspect relevant UUIDs. No automatic task selection, command replay, remote observation or approval. Reconcile relevant changes before reusing earlier results.',
    examples: ['clinx context feature --focus build', 'clinx context feature --json'],
  },
  validate: {
    usage: 'validate [ID]',
    summary: 'Check workspace or task structure and references without running commands',
    options: [],
    positionals: 2,
    details:
      'Requires clinx.config.json. With an ID, validates that task and its selected sources; without one, validates all configured roots. Does not prove semantic completeness, command availability or runtime readiness.',
    examples: ['clinx validate', 'clinx validate feature --json'],
  },
  verify: {
    usage: 'verify ID [--claim NAME] [--run [--allow-external] [--work UUID] [--candidate JSON]]',
    summary: 'Preview checks, or execute authorized checks and retain a receipt',
    options: ['claim', 'run', 'allow-external', 'work', 'candidate'],
    positionals: 2,
    details:
      'Requires declared defaultClaim, claims and obligations; continuity-only tasks must first be revised to include them. Defaults to a read-only preview, not a passing verdict. --run executes reviewed checks with inherited OS permissions, environment and network. --allow-external also requires --run and real task-specific authority; it is not an approval credential. Exit 0 supported, 1 failed, 2 unresolved, 3 input/operational error. Commands must complete; do not register a permanent server process as a check. --work UUID requires --run and a confirmed browser AI work record with an unchanged task/project binding. It records an explicit check attempt for that work, inherits its selected scenario, and returns an execution ID; it grants no additional authority and does not attest AI authorship. --candidate JSON accepts {id,digest,observation?:{id,digest}}, optionally with --work. The runner supplies CLINX_VERIFICATION_CANDIDATE and CLINX_VERIFICATION_TARGET (verified archive paths and a fresh capture output path for a run-only HTTP check). Candidate-specific run-only support requires a fresh capture matching the selected artifact and instance; missing, old or mismatching captures remain unresolved while the raw execution is retained. Ordinary source-bound checks remain source evidence. Neither association nor capture is platform attestation or acceptance.',
    examples: [
      'clinx verify feature',
      'clinx verify feature --run --json',
      'clinx verify feature --claim local --run',
    ],
  },
  reconcile: {
    usage: 'reconcile ID --receipt PATH [--claim NAME]',
    summary: 'Interpret a saved receipt against current declared inputs without rerunning',
    options: ['receipt', 'claim'],
    positionals: 2,
    details:
      'Receipt paths are relative to --root (or absolute inside that root), unlike --file imports. Does not combine receipts, observe remote state or grant approval. Stale or unknown applicability cannot support a current claim.',
    examples: ['clinx reconcile feature --receipt .clinx/runs/RUN/receipt.json --json'],
  },
};

// One launch profile preserves the existing permissions and recovery semantics.
commands.open = {
  ...commands.workbench!,
  usage: commands.workbench!.usage.replace(/^workbench/, 'open') + ' [--no-browser]',
  options: [...commands.workbench!.options, 'no-browser'],
  summary: 'Open clinx for projects, work, shared resources and teams',
  details:
    'Starts the local product and prints its private URL. In an interactive terminal it opens the system browser; --no-browser, --json and headless output suppress automatic opening. Browser-launch failure leaves the service running and prints its URL. Projects, work, shared resources and teams are available from this entry. Team creation does not require code configuration. It uses the same local editing, review, conflict and recovery profile as workbench; project checks remain opt-in through --allow-checks and execution still requires a reviewed plan. Existing workbench commands remain compatible. No agent turn starts on page navigation. Keep the local URL private. Ctrl+C closes the product and services or Codex processes it started. Use review for a read-only default or workbench --help for the detailed native-host permissions.',
  examples: [
    'clinx open',
    'clinx open --locale en',
    'clinx open --root ./workspace --allow-checks',
  ],
};

export const commandGroups = {
  'Start or troubleshoot': [
    'open',
    'workbench',
    'status',
    'init',
    'resources',
    'example list',
    'example copy',
    'metrics',
    'activity status',
    'activity configure',
    'activity capture',
  ],
  'Optional delivery records': [
    'task list',
    'task show',
    'task add',
    'task revise',
    'task checkpoint',
    'task revision-recover',
    'task revision-receipt',
    'task handoff',
    'task continue',
    'task sessions',
    'task host-operation',
    'context',
    'delivery',
    'review',
    'feedback add',
    'feedback update',
    'feedback list',
    'feedback handoff',
  ],
  'Inspect and verify': [
    'inspect',
    'validate',
    'verify',
    'reconcile',
    'evidence attach',
    'evidence list',
    'candidate producer',
    'candidate add',
    'candidate list',
    'candidate observe',
    'candidate observations',
  ],
  'Reuse a workspace definition': ['workspace export', 'workspace preview', 'workspace apply'],
  'Shared collaboration': [
    'team connect',
    'team connections',
    'team work',
    'team link',
    'team links',
    'team candidate',
    'team candidate-status',
    'team adopt-feedback',
    'team feedback-status',
    'team act',
    'team action-status',
    'team backup',
    'team backup-verify',
    'team backup-restore',
    'team init',
    'team member-add',
    'team database-init',
    'team database-attach',
    'team member-list',
    'team member-rotate',
    'team member-revoke',
    'team serve',
    'team share',
    'team share-status',
    'team updates',
  ],
  'Find and adopt resources': [
    'resource search',
    'resource show',
    'resource snapshot',
    'resource capture',
    'resource adopt',
    'resource decision',
    'resource observation',
    'resource observation-remove',
    'resource contribute',
    'resource contribution-status',
    'resource reviews',
    'resource review-evidence',
    'resource review-show',
    'resource review',
    'resource improve',
    'resource collection',
    'resource collection-use',
    'resource collection-status',
    'resource import-git',
    'resource catalog-migrate',
    'resource request',
    'resource project',
  ],
  'Maintain installed Skills': [
    'skill status',
    'skill update',
    'skill remove',
    'skill managed',
    'skill discover',
    'skill manage',
  ],
};

export function commandHelp(key = '') {
  const command = Object.hasOwn(commands, key) ? commands[key] : undefined;
  const entries = command
    ? [[key, command] as const]
    : Object.entries(commands).filter(([name]) => !key || name.startsWith(`${key} `));
  if (!entries.length) return null;
  return {
    name: 'clinx',
    topic: key || 'overview',
    summary: 'AI-native full-stack engineering: optional CLI support for agent-led delivery',
    commands: Object.fromEntries(entries),
    common:
      '--root DIRECTORY (default: invoking cwd, no parent discovery), --json, -h/--help, -v/--version',
    boundaries:
      'Model access stays with the selected native host. No environment setup, automatic deployment, telemetry or publication. CLI commands do not prompt; the workbench uses explicit UI actions. Preview/structure success is not a verified claim.',
    exitCodes: {
      0: 'valid / local mutation / preview / supported claim / confirmed sharing',
      1: 'failed claim / rejected sharing',
      2: 'unresolved claim / unknown sharing',
      3: 'input or operational error',
    },
  };
}

export function renderHelp(key = ''): string | null {
  const help = commandHelp(key);
  if (!help) return null;
  const entries = Object.values(help.commands);
  return [
    `clinx — ${help.summary}`,
    '',
    ...(Object.hasOwn(commands, key)
      ? entries.flatMap((c) => [
          `Usage: clinx ${c.usage}`,
          '',
          c.summary,
          '',
          c.details,
          '',
          'Examples:',
          ...c.examples.map((e) => `  ${e}`),
        ])
      : [
          ...(!key
            ? Object.entries(commandGroups).flatMap(([group, names]) => [
                `${group}:`,
                ...names.map(
                  (name) => `  ${commands[name]!.usage}\n    ${commands[name]!.summary}`,
                ),
                '',
              ])
            : ['Commands:', ...entries.map((c) => `  ${c.usage}\n    ${c.summary}`)]),
          '',
          'Start with your agent: give it the requirement; reuse known project context. The CLI is optional.',
          'If you need workspace-local Skills: clinx init --agent codex --apply',
          'Unsure about local setup? clinx status (no initialization required).',
          'Use clinx COMMAND --help for examples and safety boundaries.',
        ]),
    '',
    help.common,
    help.boundaries,
    'Exit codes: 0 valid/preview/supported/confirmed, 1 failed claim or rejected sharing, 2 unresolved claim or unknown sharing, 3 error.',
    '',
  ].join('\n');
}
