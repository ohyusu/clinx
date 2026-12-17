import { execFile } from 'node:child_process';
import { parseArgs } from 'node:util';
import { isAbsolute, relative, resolve, dirname } from 'node:path';
import { access, lstat } from 'node:fs/promises';
import { inside, MAX_FILE_BYTES, readJson, sourceRoots, writeNew } from './files.js';
import { inspect } from './inspect.js';
import { addEvidence, listEvidence } from './evidence.js';
import { openWorkspace, taskSources } from './workspace.js';
import {
  previewTaskRevisionRecovery,
  applyTaskRevisionRecovery,
  inspectTaskRevisionReceipt,
} from './task-revision-transaction.js';
import { addTask, checkpoint, context, listTasks, readTask, reviseTask, showTask } from './task.js';
import {
  focusSchema,
  teamMemberInputSchema,
  teamWorkspaceSchema,
  productResourceQuerySchema,
  productMaterialDecisionSchema,
} from './schema.js';
import {
  initTeamStore,
  initTeamPostgresStore,
  attachTeamPostgresStore,
  listTeamMembers,
  addTeamMember,
  rotateTeamMemberCredential,
  revokeTeamMember,
} from './team-store.js';
import { startTeamServer } from './team-server.js';
import { createTeamBackup, verifyTeamBackup, restoreTeamBackup } from './team-backup.js';
import { teamHtml, teamPolicy } from './team-ui.js';
import {
  previewTeamShare,
  shareTeamRequirement,
  inspectTeamShare,
  inspectTeamUpdates,
} from './team-share.js';
import {
  previewTeamConnection,
  saveTeamConnection,
  listTeamConnections,
  listRemoteTeamWork,
  previewTeamAction,
  submitTeamAction,
  inspectTeamAction,
} from './team-client.js';
import { previewTeamLink, saveTeamLink, listTeamLinks } from './team-links.js';
import {
  previewTeamCandidatePublication,
  publishTeamCandidate,
  inspectTeamCandidatePublication,
} from './team-candidates.js';
import {
  previewTeamFeedbackAdoption,
  adoptTeamFeedback,
  inspectTeamFeedbackAdoption,
} from './team-feedback.js';
import { previewChecks, reconcile, verify } from './verify.js';
import { version } from './version.js';
import { init, manageSkill, listResourceSkills, manageResourceSkill } from './install.js';
import { observeResourceSkillDiscovery } from './host-skill-discovery.js';
import {
  resolveResourceCollection,
  previewResourceCollectionUse,
  applyResourceCollectionUse,
  readResourceCollectionDecision,
} from './product-resource-collections.js';
import {
  previewProductGitSkill,
  applyProductGitSkill,
  applyProductResourceImprovement,
  inspectProductRequest,
  previewLocalCatalogMigration,
  applyLocalCatalogMigration,
} from './product-catalog.js';
import { socketIdentity } from './codex-socket.js';
import {
  readNativeSkillReadObservation,
  removeNativeSkillReadObservation,
} from './native-skill-observation.js';
import {
  previewTeamResourceContribution,
  applyTeamResourceContribution,
  inspectTeamResourceContribution,
} from './team-resource-contribution.js';
import {
  readResourceReview,
  listResourceReviews,
  resourceReviewEvidence,
  previewResourceReview,
  applyResourceReview,
  previewResourceImprovement,
} from './resource-learning.js';
import {
  captureProductResource,
  projectCatalogSkill,
  readMaterialResourceCatalog,
  readMaterialResourceDetail,
} from './product-resource-adapters.js';
import {
  decideProductMaterial,
  previewMaterialAdoption,
  readMaterialDecision,
  readResourceSnapshot,
} from './product-materials.js';
import { commands, commandHelp, renderHelp } from './commands.js';
import { CliError, errorResult, renderError, renderResult } from './output.js';
import { resources, exampleCatalog, copyExample } from './resources.js';
import { status } from './status.js';
import { delivery } from './delivery.js';
import { addFeedback, updateFeedback, listFeedback } from './feedback.js';
import { listHostSessions } from './host-sessions.js';
import { taskHandoff } from './task-handoff.js';
import {
  prepareHostContinuation,
  continueInHost,
  inspectHostContinuation,
} from './host-continuation.js';
import { feedbackHandoff } from './feedback-handoff.js';
import { startReview } from './review.js';
import { verifyFromWork } from './review-execution.js';
import { metrics } from './metrics.js';
import { activityReport, configureActivity, captureActivity } from './activity-ledger.js';
import {
  exportWorkspaceDefinition,
  previewWorkspaceDefinition,
  applyWorkspaceDefinition,
} from './workspace-definition.js';
import { candidateGoalProducer } from './candidate-goal-producer.js';
import {
  saveCandidate,
  readCandidate,
  listCandidates,
  candidateProducer,
} from './experience-candidates.js';
import {
  saveCandidateObservation,
  readCandidateObservation,
  listCandidateObservations,
} from './candidate-observations.js';

export const help = renderHelp()!;

async function launchProductBrowser(url: string): Promise<boolean> {
  const executable =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'linux'
        ? 'xdg-open'
        : process.platform === 'win32'
          ? 'explorer'
          : undefined;
  if (!executable) return false;
  return new Promise((resolve) => {
    execFile(executable, [url], { timeout: 5_000, windowsHide: true }, (error) => resolve(!error));
  });
}

async function readInput(file: string): Promise<unknown> {
  if (file !== '-') return readJson(resolve(file));
  if (process.stdin.isTTY)
    throw new CliError(
      'USAGE',
      '--file - requires piped JSON',
      'Pipe a complete JSON document or pass --file PATH; clinx does not prompt for input.',
    );
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_FILE_BYTES)
      throw new CliError(
        'INVALID_INPUT',
        'Standard input exceeds 8 MiB',
        'Pass a bounded JSON document; reference large artifacts by path.',
      );
    chunks.push(bytes);
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch {
    throw new SyntaxError('Invalid JSON on standard input; inspect the input locally');
  }
}

async function memberCredential(
  action: () => Promise<{ member: unknown; credential: string }>,
  destination?: string,
) {
  const path = destination === undefined ? undefined : resolve(destination);
  if (path !== undefined) {
    await access(dirname(path));
    try {
      await lstat(path);
      throw new CliError(
        'OUTPUT_EXISTS',
        'Credential output already exists',
        'Choose a new private output file; credentials are never overwritten.',
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const result = await action();
  if (path === undefined) return result;
  try {
    await writeNew(path, JSON.stringify(result, null, 2) + '\n');
  } catch {
    throw new CliError(
      'CREDENTIAL_OUTPUT_FAILED',
      'The member credential changed, but its output file could not be saved',
      'Inspect member-list, then explicitly rotate that member credential to a new private file. Do not assume the previous credential remains valid.',
    );
  }
  return { member: result.member, credentialFile: path, credentialSaved: true };
}

async function serveTeam(
  directory: string,
  options: { port: number; locale: 'en' | 'zh-CN'; publicOrigin?: string },
  json: boolean,
): Promise<number> {
  let server: Awaited<ReturnType<typeof startTeamServer>> | undefined;
  let stopRequested = false;
  let complete!: () => void;
  let failed!: (error: unknown) => void;
  const stopped = new Promise<void>((resolve, reject) => {
    complete = resolve;
    failed = reject;
  });
  const stop = () => {
    stopRequested = true;
    if (server) void server.close().then(complete, failed);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    server = await startTeamServer(directory, {
      port: options.port,
      locale: options.locale,
      ...(options.publicOrigin === undefined ? {} : { publicOrigin: options.publicOrigin }),
      page: { html: teamHtml(options.locale), contentSecurityPolicy: teamPolicy },
    });
    if (stopRequested) stop();
    else
      process.stdout.write(
        json
          ? JSON.stringify({
              mode: 'team',
              url: server.url,
              port: server.port,
              loopbackOnly: true,
              publicOriginConfigured: options.publicOrigin !== undefined,
            }) + '\n'
          : options.locale === 'zh-CN'
            ? 'clinx 团队协同：' +
              server.url +
              '\n使用各自的成员凭证连接。需求、成果和决定在这里共享，执行仍在原开发环境进行。Ctrl+C 停止服务。\n'
            : 'clinx team: ' +
              server.url +
              '\nConnect with your own member credential. Share requirements, results and decisions; execution remains in its original environment. Ctrl+C stops this service.\n',
      );
    await stopped;
    return 0;
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

export async function main(argv: string[]): Promise<number> {
  let json = argv.includes('--json');
  let key = '';
  try {
    const { values, positionals, tokens } = parseArgs({
      args: argv,
      tokens: true,
      allowPositionals: true,
      strict: true,
      options: {
        root: { type: 'string' },
        agent: { type: 'string' },
        file: { type: 'string' },
        reason: { type: 'string' },
        focus: { type: 'string' },
        purpose: { type: 'string' },
        investigation: { type: 'string' },
        'investigation-previous': { type: 'string' },
        'requirement-investigation': { type: 'string' },
        feedback: { type: 'string' },
        'feedback-selection': { type: 'string' },
        scenario: { type: 'string' },
        verification: { type: 'string' },
        candidate: { type: 'string' },
        work: { type: 'string' },
        'work-item': { type: 'string' },
        claim: { type: 'string' },
        receipt: { type: 'string' },
        record: { type: 'string' },
        delivery: { type: 'string' },
        turn: { type: 'string' },
        host: { type: 'string' },
        'claude-sdk': { type: 'string' },
        'launch-digest': { type: 'string' },
        source: { type: 'string' },
        connection: { type: 'string' },
        type: { type: 'string' },
        project: { type: 'string' },
        tag: { type: 'string' },
        action: { type: 'string' },
        attachment: { type: 'string' },
        task: { type: 'string' },
        session: { type: 'string' },
        digest: { type: 'string' },
        to: { type: 'string' },
        locale: { type: 'string' },
        port: { type: 'string' },
        'no-browser': { type: 'boolean' },
        'public-origin': { type: 'string' },
        postgres: { type: 'boolean' },
        'allow-feedback': { type: 'boolean' },
        'allow-team-writes': { type: 'boolean' },
        'allow-task-writes': { type: 'boolean' },
        'allow-checks': { type: 'boolean' },
        'allow-workspace-setup': { type: 'boolean' },
        'allow-source-registration': { type: 'boolean' },
        'allow-source-relocation': { type: 'boolean' },
        'allow-check-writes': { type: 'boolean' },
        'allow-attachments': { type: 'boolean' },
        'allow-host-setup': { type: 'boolean' },
        'allow-host-read': { type: 'boolean' },
        'allow-host-turns': { type: 'boolean' },
        'allow-host-create': { type: 'boolean' },
        'codex-socket': { type: 'string' },
        'with-codex': { type: 'boolean' },
        limit: { type: 'string' },
        after: { type: 'string' },
        apply: { type: 'boolean' },
        run: { type: 'boolean' },
        'allow-external': { type: 'boolean' },
        json: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
    json = values.json ?? false;
    if (tokens.filter((token) => token.kind === 'option' && token.name === 'work-item').length > 1)
      throw new CliError(
        'USAGE',
        'Use --work-item only once',
        'Pass one explicit work item identity; repeated selectors are ambiguous.',
      );
    for (const selector of ['feedback', 'feedback-selection'])
      if (tokens.filter((token) => token.kind === 'option' && token.name === selector).length > 1)
        throw new CliError(
          'USAGE',
          `Use --${selector} only once`,
          'Pass one explicit feedback identity and inspected version; repeated selectors are ambiguous.',
        );
    const [command, sub, extra] = positionals;
    key = [
      'task',
      'evidence',
      'skill',
      'resource',
      'example',
      'feedback',
      'candidate',
      'workspace',
      'team',
      'activity',
    ].includes(command ?? '')
      ? [command, sub].filter(Boolean).join(' ')
      : (command ?? '');
    if (values.help || !command || command === 'help') {
      const topic = command === 'help' ? positionals.slice(1).join(' ') : key;
      const content = json ? commandHelp(topic) : renderHelp(topic);
      if (!content)
        throw new CliError(
          'USAGE',
          `Unknown help topic: ${topic}`,
          'Run clinx --help for available commands.',
        );
      if (!values.version) {
        process.stdout.write(json ? `${JSON.stringify(content, null, 2)}\n` : (content as string));
        return 0;
      }
    }
    if (values.version) {
      if (command)
        throw new CliError('USAGE', '--version is a top-level option', 'Run clinx --version.');
      process.stdout.write(
        json ? `${JSON.stringify({ name: 'clinx', version })}\n` : `${version}\n`,
      );
      return 0;
    }
    const root = resolve(values.root ?? process.cwd());
    const required = (value: string | undefined, label: string) => {
      if (!value)
        throw new CliError(
          'USAGE',
          `Missing ${label}`,
          `Run clinx ${key} --help for an input example.`,
        );
      return value;
    };
    if (!Object.hasOwn(commands, key))
      throw new CliError(
        'USAGE',
        `Unknown command: ${key}`,
        'Run clinx --help for available commands.',
      );
    const definition = commands[key]!;
    for (const option of Object.keys(values))
      if (!['root', 'json'].includes(option) && !definition.options.includes(option))
        throw new CliError(
          'USAGE',
          `--${option} is not valid for ${key}`,
          `Run clinx ${key} --help.`,
        );
    if (positionals.length > definition.positionals)
      throw new CliError(
        'USAGE',
        'Unexpected positional arguments',
        `Usage: clinx ${definition.usage}`,
      );
    for (const [option, value] of Object.entries(values))
      if (typeof value === 'string' && !value.trim())
        throw new CliError(
          'USAGE',
          `--${option} must not be blank`,
          `Omit --${option} to use its default, or supply a valid value.`,
        );
    if (values.limit !== undefined && !/^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$/.test(values.limit))
      throw new CliError(
        'USAGE',
        '--limit must be an integer from 1 to 200',
        `Run clinx ${key} --help.`,
      );
    if (
      command === 'status' &&
      sub !== undefined &&
      (values.limit !== undefined || values.after !== undefined)
    )
      throw new CliError(
        'USAGE',
        'Pagination is not used with a selected status task',
        'Omit --limit and --after when providing a task ID.',
      );
    const page = {
      ...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
      ...(values.after === undefined ? {} : { after: values.after }),
    };
    if (definition.options.includes('file')) required(values.file, '--file');
    if (key === 'task revise') required(values.reason, '--reason');
    if (['context', 'verify', 'reconcile', 'delivery'].includes(key)) required(sub, 'task ID');
    if (
      [
        'task revise',
        'task checkpoint',
        'task handoff',
        'evidence attach',
        'evidence list',
      ].includes(key)
    )
      required(extra, 'task ID');
    if (key === 'reconcile') required(values.receipt, '--receipt');
    if (values.work !== undefined && !values.run)
      throw new CliError(
        'USAGE',
        '--work requires verify --run',
        'Preview checks first, then explicitly associate an authorized run with its AI work.',
      );
    if (
      values.candidate !== undefined &&
      (!values.run ||
        tokens.filter((token) => token.kind === 'option' && token.name === 'candidate').length !==
          1)
    )
      throw new CliError(
        'USAGE',
        '--candidate requires verify --run and may be supplied only once',
        'Select one exact candidate and optional observation using their returned IDs and digests.',
      );
    if (command === 'feedback' || command === 'candidate') required(extra, 'task ID');
    if (key === 'candidate producer') {
      for (const name of ['record', 'delivery', 'turn'])
        if (tokens.filter((token) => token.kind === 'option' && token.name === name).length > 1)
          throw new CliError('USAGE', `Use --${name} only once`, 'Select one exact producer.');
      if ((values.record === undefined) === (values.delivery === undefined))
        throw new CliError(
          'USAGE',
          'Choose --record or --delivery for the candidate producer',
          'Use one original work record or one native delivery; their identities cannot be mixed.',
        );
      if (values.turn !== undefined && values.delivery === undefined)
        throw new CliError(
          'USAGE',
          '--turn requires --delivery',
          'Select the native delivery containing this exact turn.',
        );
    }
    if (['feedback update', 'feedback handoff'].includes(key)) required(values.record, '--record');
    if (values.locale !== undefined && values.locale !== 'en' && values.locale !== 'zh-CN')
      throw new CliError(
        'USAGE',
        '--locale must be en or zh-CN',
        'Choose a supported HTML interface language.',
      );
    if (
      values.locale !== undefined &&
      !values.to &&
      command !== 'review' &&
      command !== 'workbench' &&
      command !== 'open' &&
      key !== 'team serve' &&
      command !== 'metrics' &&
      key !== 'feedback handoff' &&
      key !== 'task continue' &&
      key !== 'task handoff'
    )
      throw new CliError(
        'USAGE',
        '--locale requires --to',
        'The locale option controls the exported HTML interface.',
      );
    if (values['allow-external'] && !values.run)
      throw new CliError(
        'USAGE',
        '--allow-external requires --run',
        'Review clinx verify --help; the flag is not an approval credential.',
      );
    let result: unknown;
    let exit = 0;
    if (
      command === 'resource' ||
      key === 'skill managed' ||
      key === 'skill manage' ||
      key === 'skill discover'
    ) {
      for (const name of [
        'connection',
        'attachment',
        'task',
        'type',
        'project',
        'tag',
        'action',
        'file',
        'digest',
        'apply',
        'limit',
        'after',
        'root',
      ])
        if (tokens.filter((token) => token.kind === 'option' && token.name === name).length > 1)
          throw new CliError(
            'USAGE',
            'Use --' + name + ' only once',
            'Select one exact resource, operation and workspace.',
          );
      const applying = values.apply === true;
      const reviewed = () => {
        if (applying !== (values.digest !== undefined))
          throw new CliError(
            'USAGE',
            'Apply requires exactly one reviewed --digest; omit both for preview.',
            'Read the preview digest before explicitly applying.',
          );
        return values.digest;
      };
      if (key === 'resource search') {
        result = await readMaterialResourceCatalog(
          root,
          values.connection ?? null,
          productResourceQuerySchema.parse({
            ...(extra === undefined ? {} : { q: extra }),
            ...(values.type === undefined ? {} : { type: values.type }),
            ...(values.project === undefined ? {} : { project: values.project }),
            ...(values.tag === undefined ? {} : { tag: values.tag }),
            ...page,
          }),
        );
      } else if (key === 'resource show') {
        result = await readMaterialResourceDetail(
          root,
          values.connection ?? null,
          required(extra, 'resource ID'),
        );
      } else if (key === 'resource snapshot') {
        result = await readResourceSnapshot(
          root,
          required(extra, 'snapshot ID'),
          required(values.digest, '--digest'),
          values.attachment,
          values.task,
        );
      } else if (key === 'resource capture') {
        if (!applying)
          throw new CliError(
            'USAGE',
            'Capturing an exact resource writes a private snapshot.',
            'Review the source version and use --apply only when authorized.',
          );
        result = await captureProductResource(
          root,
          await readInput(required(values.file, '--file')),
        );
      } else if (key === 'resource adopt') {
        const input = productMaterialDecisionSchema.parse(
          await readInput(required(values.file, '--file')),
        );
        if (input.expectedPreviewDigest !== undefined)
          throw new CliError(
            'USAGE',
            'Pass the reviewed preview digest using --digest, not in the input file.',
            'Keep the original decision identity and input.',
          );
        if (input.decision === 'reject') {
          if (!applying || values.digest !== undefined)
            throw new CliError(
              'USAGE',
              'Rejection records a decision and requires --apply without a preview digest.',
              'It does not modify the task agreement.',
            );
          result = await decideProductMaterial(root, input);
        } else {
          const previewDigest = reviewed();
          result = applying
            ? await decideProductMaterial(root, { ...input, expectedPreviewDigest: previewDigest })
            : await previewMaterialAdoption(root, input.taskId, input.snapshotId, {
                decision: input.decision,
                useAs: input.useAs,
              });
        }
      } else if (key === 'resource decision') {
        const observation = await readMaterialDecision(root, required(extra, 'decision ID'));
        result = observation;
        exit = observation.state === 'saved' ? 0 : 2;
      } else if (key === 'resource observation') {
        result = await readNativeSkillReadObservation(
          root,
          required(values.task, '--task'),
          required(extra, 'operation ID'),
        );
      } else if (key === 'resource observation-remove') {
        const digest = reviewed();
        if (!applying)
          throw new CliError(
            'USAGE',
            'Read the exact observation digest before deletion.',
            'Use resource observation, then --apply --digest HASH.',
          );
        result = await removeNativeSkillReadObservation(
          root,
          required(values.task, '--task'),
          required(extra, 'operation ID'),
          { digest },
        );
      } else if (key === 'resource contribute') {
        const digest = reviewed(),
          input = await readInput(required(values.file, '--file'));
        if (!input || typeof input !== 'object' || Array.isArray(input) || 'previewDigest' in input)
          throw new CliError(
            'USAGE',
            'Use the unchanged contribution input.',
            'Pass the reviewed digest separately with --apply.',
          );
        result = applying
          ? await applyTeamResourceContribution(root, { ...input, previewDigest: digest })
          : await previewTeamResourceContribution(root, input);
      } else if (key === 'resource contribution-status') {
        const observed = await inspectTeamResourceContribution(
          root,
          required(extra, 'contribution ID'),
        );
        result = observed;
        exit = observed.state === 'observed' ? 0 : 2;
      } else if (key === 'resource reviews') {
        result = await listResourceReviews(root, required(extra, 'task ID'));
      } else if (key === 'resource review-evidence') {
        result = await resourceReviewEvidence(root, required(extra, 'task ID'));
      } else if (key === 'resource review-show') {
        result = await readResourceReview(
          root,
          required(values.task, '--task'),
          required(extra, 'review ID'),
        );
      } else if (key === 'resource review') {
        const digest = reviewed(),
          review = await readInput(required(values.file, '--file'));
        result = applying
          ? await applyResourceReview(root, { review, previewDigest: digest })
          : await previewResourceReview(root, review);
      } else if (key === 'resource improve') {
        const digest = reviewed(),
          input = await readInput(required(values.file, '--file'));
        if (!input || typeof input !== 'object' || Array.isArray(input) || 'previewDigest' in input)
          throw new CliError(
            'USAGE',
            'Use the unchanged improvement selection.',
            'Pass its reviewed digest separately with --apply.',
          );
        result = applying
          ? await applyProductResourceImprovement(root, { ...input, previewDigest: digest })
          : await previewResourceImprovement(root, input);
      } else if (key === 'resource collection') {
        result = await resolveResourceCollection(
          root,
          await readInput(required(values.file, '--file')),
        );
      } else if (key === 'resource collection-use') {
        const digest = reviewed(),
          input = await readInput(required(values.file, '--file'));
        if (
          !input ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          'expectedPreviewDigest' in input
        )
          throw new CliError(
            'USAGE',
            'Use the unchanged collection selection.',
            'Pass the reviewed digest separately with --apply.',
          );
        result = applying
          ? await applyResourceCollectionUse(root, { ...input, expectedPreviewDigest: digest })
          : await previewResourceCollectionUse(root, input);
      } else if (key === 'resource collection-status') {
        const observed = await readResourceCollectionDecision(
          root,
          required(extra, 'operation ID'),
        );
        result = observed;
        exit = observed.state === 'saved' ? 0 : 2;
      } else if (key === 'resource import-git') {
        const previewDigest = reviewed();
        const input = await readInput(required(values.file, '--file'));
        if (!input || typeof input !== 'object' || Array.isArray(input) || 'previewDigest' in input)
          throw new CliError(
            'USAGE',
            'Use an exact Git import selection without previewDigest in the input file.',
            'Pass the reviewed digest separately with --apply.',
          );
        result = applying
          ? await applyProductGitSkill(root, { ...input, previewDigest })
          : await previewProductGitSkill(root, input);
      } else if (key === 'resource catalog-migrate') {
        const digest = reviewed();
        result = applying
          ? await applyLocalCatalogMigration(root, required(digest, '--digest'))
          : await previewLocalCatalogMigration(root);
      } else if (key === 'resource request') {
        const observed = await inspectProductRequest(root, required(extra, 'request ID'));
        result = observed;
        exit = observed.state === 'committed' ? 0 : 2;
      } else if (key === 'resource project') {
        const previewDigest = reviewed();
        const input = await readInput(required(values.file, '--file'));
        if (!input || typeof input !== 'object' || Array.isArray(input) || 'previewDigest' in input)
          throw new CliError(
            'USAGE',
            'Use an exact resource selection without a previewDigest in the input file.',
            'Pass the reviewed digest separately with --apply.',
          );
        result = await projectCatalogSkill(
          root,
          { ...input, ...(previewDigest === undefined ? {} : { previewDigest }) },
          applying,
        );
      } else if (key === 'skill discover') {
        if (
          tokens.filter((token) => token.kind === 'option' && token.name === 'codex-socket')
            .length !== 1
        )
          throw new CliError(
            'USAGE',
            'Select exactly one --codex-socket',
            'Use the already-running authorized local native endpoint.',
          );
        const observed = await observeResourceSkillDiscovery(
          root,
          required(extra, 'Skill name'),
          await socketIdentity(required(values['codex-socket'], '--codex-socket')),
        );
        result = observed;
        exit = observed.state === 'discovered' ? 0 : 2;
      } else if (key === 'skill managed') {
        result = await listResourceSkills(root);
      } else if (key === 'skill manage') {
        const previewDigest = reviewed();
        result = await manageResourceSkill(
          root,
          {
            name: required(extra, 'Skill name'),
            action: required(values.action, '--action'),
            ...(previewDigest === undefined ? {} : { previewDigest }),
          },
          applying,
        );
      }
    } else if (command === 'team') {
      const bridge = {
        connect: { preview: previewTeamConnection, save: saveTeamConnection },
        link: { preview: previewTeamLink, save: saveTeamLink },
        candidate: { preview: previewTeamCandidatePublication, save: publishTeamCandidate },
        'adopt-feedback': { preview: previewTeamFeedbackAdoption, save: adoptTeamFeedback },
        act: { preview: previewTeamAction, save: submitTeamAction },
      };
      if (sub !== undefined && Object.hasOwn(bridge, sub)) {
        const action = bridge[sub as keyof typeof bridge];
        const input = await readInput(required(values.file, '--file'));
        if (values.apply)
          result = await action.save(root, input, required(values.digest, '--digest'));
        else {
          if (values.digest !== undefined)
            throw new CliError(
              'USAGE',
              '--digest requires --apply',
              'Preview first, then apply the exact reviewed digest.',
            );
          result = await action.preview(root, input);
        }
      } else if (sub === 'connections') result = await listTeamConnections(root);
      else if (sub === 'links') result = await listTeamLinks(root, extra);
      else if (sub === 'work')
        result = await listRemoteTeamWork(root, required(extra, 'connection ID'), {
          ...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
          ...(values.after === undefined ? {} : { cursor: values.after }),
        });
      else if (sub === 'candidate-status')
        result = await inspectTeamCandidatePublication(root, required(extra, 'request ID'));
      else if (sub === 'feedback-status')
        result = await inspectTeamFeedbackAdoption(root, required(extra, 'adoption ID'));
      else if (sub === 'action-status')
        result = await inspectTeamAction(root, required(extra, 'request ID'));
      else if (sub === 'backup') result = await createTeamBackup(root, required(values.to, '--to'));
      else if (sub === 'backup-verify') result = await verifyTeamBackup(root);
      else if (sub === 'backup-restore') {
        for (const name of ['root', 'to', 'apply', 'digest', 'postgres'])
          if (tokens.filter((token) => token.kind === 'option' && token.name === name).length > 1)
            throw new CliError(
              'USAGE',
              'Use --' + name + ' only once',
              'Select one exact backup and fresh destination.',
            );
        if (values.apply !== true || values.digest === undefined)
          throw new CliError(
            'USAGE',
            'Restore requires an explicit reviewed backup digest.',
            'Run team backup-verify --root BACKUP, then restore to a fresh directory with --apply --digest HASH.',
          );
        result = await restoreTeamBackup(root, required(values.to, '--to'), values.digest, {
          postgres: values.postgres === true,
        });
      } else if (sub === 'database-init' || sub === 'database-attach') {
        for (const name of ['root', 'record', 'file'])
          if (tokens.filter((token) => token.kind === 'option' && token.name === name).length > 1)
            throw new CliError(
              'USAGE',
              'Use --' + name + ' only once',
              'Select one exact PostgreSQL workspace.',
            );
        result =
          sub === 'database-attach'
            ? await attachTeamPostgresStore(root, required(values.record, '--record'))
            : await initTeamPostgresStore(
                root,
                required(values.record, '--record'),
                teamWorkspaceSchema
                  .pick({ name: true })
                  .parse(await readInput(required(values.file, '--file'))),
              );
      } else if (sub === 'init')
        result = await initTeamStore(
          root,
          teamWorkspaceSchema
            .pick({ name: true })
            .parse(await readInput(required(values.file, '--file'))),
        );
      else if (sub === 'updates') {
        result = await inspectTeamUpdates(
          root,
          required(extra, 'task ID'),
          await readInput(required(values.file, '--file')),
          {
            ...(values.limit === undefined ? {} : { limit: Number(values.limit) }),
            ...(values.after === undefined ? {} : { after: values.after }),
          },
        );
      } else if (sub === 'share' || sub === 'share-status') {
        const taskId = required(extra, 'task ID');
        const input = await readInput(required(values.file, '--file'));
        if (sub === 'share-status') result = await inspectTeamShare(root, taskId, input);
        else if (values.apply)
          result = await shareTeamRequirement(
            root,
            taskId,
            input,
            required(values.digest, '--digest'),
          );
        else {
          if (values.digest !== undefined)
            throw new CliError(
              'USAGE',
              '--digest requires --apply',
              'Preview first, then apply the exact reviewed digest.',
            );
          result = await previewTeamShare(root, taskId, input);
        }
        if (result && typeof result === 'object' && 'state' in result)
          exit = result.state === 'confirmed' ? 0 : result.state === 'rejected' ? 1 : 2;
      } else if (sub === 'member-list') result = { members: await listTeamMembers(root) };
      else if (sub === 'member-add') {
        const input = teamMemberInputSchema.parse(await readInput(required(values.file, '--file')));
        result = await memberCredential(() => addTeamMember(root, input), values.to);
      } else if (sub === 'member-rotate') {
        result = await memberCredential(
          () => rotateTeamMemberCredential(root, required(extra, 'member ID')),
          values.to,
        );
      } else if (sub === 'member-revoke')
        result = await revokeTeamMember(root, required(extra, 'member ID'));
      else if (sub === 'serve') {
        if (
          values.port !== undefined &&
          (!/^(0|[1-9][0-9]{0,4})$/.test(values.port) || Number(values.port) > 65535)
        )
          throw new CliError(
            'USAGE',
            '--port must be 0–65535',
            'Use 0 for an available loopback port.',
          );
        return await serveTeam(
          root,
          {
            port: Number(values.port ?? 0),
            locale: values.locale === 'en' ? 'en' : 'zh-CN',
            ...(values['public-origin'] === undefined
              ? {}
              : { publicOrigin: values['public-origin'] }),
          },
          json,
        );
      }
      if (result && typeof result === 'object' && 'state' in result) {
        if (result.state === 'rejected') exit = 1;
        else if (result.state === 'unknown' || result.state === 'pending') exit = 2;
      }
    } else if (command === 'review' || command === 'workbench' || command === 'open') {
      const workbench = command === 'workbench' || command === 'open';
      if (values['claude-sdk'] !== undefined && !values['allow-host-read'])
        throw new CliError(
          'USAGE',
          '--claude-sdk requires --allow-host-read.',
          'Select both to enable explicit local Claude metadata reads.',
        );
      if (
        values.port !== undefined &&
        (!/^(0|[1-9][0-9]{0,4})$/.test(values.port) || Number(values.port) > 65535)
      )
        throw new CliError(
          'USAGE',
          '--port must be 0–65535',
          'Use 0 for an available loopback port.',
        );
      if (sub === undefined && (values.receipt !== undefined || values.claim !== undefined))
        throw new CliError(
          'USAGE',
          'Select a task ID for receipts or claims',
          'Use clinx review ID for a selected task, or omit these options to browse.',
        );
      let session: Awaited<ReturnType<typeof startReview>> | undefined;
      let stoppingRequested = false;
      const stop = () => {
        stoppingRequested = true;
        void session?.stop().catch((error: unknown) => {
          process.stderr.write(renderError(errorResult(error, 'review')));
          process.exitCode = 3;
        });
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      try {
        session = await startReview(root, sub, {
          ...(values.receipt === undefined ? {} : { receipt: values.receipt }),
          ...(values.claim === undefined ? {} : { claim: values.claim }),
          ...(values.locale === undefined ? {} : { locale: values.locale as 'en' | 'zh-CN' }),
          port: Number(values.port ?? 0),
          allowFeedback: workbench || (values['allow-feedback'] ?? false),
          allowTeamWrites: workbench || (values['allow-team-writes'] ?? false),
          allowTaskWrites: workbench || (values['allow-task-writes'] ?? false),
          allowChecks: values['allow-checks'] ?? false,
          allowWorkspaceSetup: workbench || (values['allow-workspace-setup'] ?? false),
          allowSourceRegistration: workbench || (values['allow-source-registration'] ?? false),
          allowSourceRelocation: workbench || (values['allow-source-relocation'] ?? false),
          allowCheckWrites: workbench || (values['allow-check-writes'] ?? false),
          allowAttachments: workbench || (values['allow-attachments'] ?? false),
          allowHostRead: values['allow-host-read'] ?? false,
          ...(values['claude-sdk'] === undefined
            ? {}
            : { claudeSdk: resolve(values['claude-sdk']) }),
          allowHostSetup: values['allow-host-setup'] ?? false,
          allowLocalHostStart: workbench,
          withCodex: values['with-codex'] ?? false,
          allowHostTurns: workbench
            ? values['codex-socket'] !== undefined || values['with-codex'] === true
            : (values['allow-host-turns'] ?? false),
          allowHostCreate: workbench
            ? values['codex-socket'] !== undefined || values['with-codex'] === true
            : (values['allow-host-create'] ?? false),
          ...(values['codex-socket'] === undefined ? {} : { codexSocket: values['codex-socket'] }),
        });
      } catch (error) {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        throw error;
      }
      if (stoppingRequested) {
        try {
          await session.stop();
        } finally {
          process.off('SIGINT', stop);
          process.off('SIGTERM', stop);
        }
        return 0;
      }
      process.stdout.write(
        json
          ? JSON.stringify({
              ...(workbench ? { mode: 'workbench' } : {}),
              taskId: session.taskId,
              url: session.url,
              allowFeedback: session.allowFeedback,
              allowTeamWrites: session.allowTeamWrites,
              allowTaskWrites: session.allowTaskWrites,
              allowChecks: session.allowChecks,
              allowWorkspaceSetup: session.allowWorkspaceSetup,
              allowSourceRegistration: session.allowSourceRegistration,
              allowSourceRelocation: session.allowSourceRelocation,
              allowCheckWrites: session.allowCheckWrites,
              allowAttachments: session.allowAttachments,
              allowHostRead: session.allowHostRead,
              allowHostSetup: session.allowHostSetup,
              allowLocalHostStart: session.allowLocalHostStart,
              allowHostTurns: session.allowHostTurns,
              allowHostCreate: session.allowHostCreate,
              ownsCodexHost: session.ownsCodexHost,
              localOnly: true,
            }) + '\n'
          : command === 'open'
            ? values.locale === 'en'
              ? `clinx: ${session.url}\nOpen this private local URL to manage projects, work, resources and teams.\nProject checks: ${session.allowChecks ? 'enabled after reviewing a plan' : 'disabled; add --allow-checks when needed'}.\nKeep this terminal open. Ctrl+C closes the local product and any services or Codex process it started.\n`
              : `clinx：${session.url}\n打开此本机私有地址，管理项目、工作、资源和团队。\n工程检查：${session.allowChecks ? '核对计划后可运行' : '未启用；需要时添加 --allow-checks'}。\n请保持终端运行。Ctrl+C 会关闭本地产品及由它启动的服务或 Codex 进程。\n`
            : workbench
              ? values.locale !== 'en'
                ? `clinx 工作台：${session.url}\n本地编辑：已启用，请在界面核对并保存具体修改。\n工程检查：${session.allowChecks ? '已启用，核对执行计划后可运行' : '未启用；需要时加 --allow-checks'}\nAI 工作：${session.ownsCodexHost ? '已启动本机 Codex 连接，核对后可新建会话和发送；仍需原生账号与模型可用' : session.allowHostTurns ? '已配置原生端点，核对后可新建会话和发送' : session.allowLocalHostStart ? '可在 AI 连接页点击连接本机 Codex，或复制上下文到已有 AI 工具' : '可复制上下文到已有 AI 工具'}\n请保管本地访问地址。Ctrl+C 停止工作台及本工作台启动的 Codex 进程（若有），可能中断其工作。\n`
                : `clinx workbench: ${session.url}\nLocal editing: enabled; review and save each change in the UI.\nProject checks: ${session.allowChecks ? 'enabled after plan review' : 'disabled; add --allow-checks when needed'}\nAI work: ${session.ownsCodexHost ? 'local Codex process started; review before session creation or sending; native account/model access still required' : session.allowHostTurns ? 'native endpoint configured; review before session creation or sending' : session.allowLocalHostStart ? 'connect the installed Codex from the AI connection page, or copy context to an existing AI tool' : 'copy context to an existing AI tool'}\nKeep the local URL private. Ctrl+C stops the workbench and any Codex process it starts, which can interrupt native work.\n`
              : `Local review: ${session.url}\nFeedback writes: ${session.allowFeedback ? 'enabled' : 'disabled'} (${session.taskId === null ? 'workspace task pages' : 'selected task'})\nTask agreement writes: ${session.allowTaskWrites ? 'enabled' : 'disabled'}\nProject checks: ${session.allowChecks ? 'enabled after explicit plan review' : 'disabled'}\nWorkspace setup: ${session.allowWorkspaceSetup ? 'enabled for missing configuration' : 'disabled'}\nSource registration: ${session.allowSourceRegistration ? 'enabled after explicit preview' : 'disabled'}\nSource relocation: ${session.allowSourceRelocation ? 'enabled after explicit preview' : 'disabled'}\nObservation attachments: ${session.allowAttachments ? 'enabled after explicit file preview' : 'disabled'}\nCheck definition writes: ${session.allowCheckWrites ? 'enabled in workspace mode' : 'disabled'}\nNative session reads: ${session.allowHostRead ? 'enabled after explicit request' : 'disabled'}\nVisual AI connection setup: ${session.allowHostSetup ? 'enabled after explicit connection check' : 'disabled'}\nNative browser turns: ${session.allowHostTurns ? 'enabled on explicitly configured Unix socket' : 'disabled'}\nNative session creation: ${session.allowHostCreate ? 'enabled after explicit request' : 'disabled'}\nKeep this URL private. Ctrl+C stops this review server and requests cancellation of its owned checks.\n`,
      );
      if (command === 'open' && !json && process.stdout.isTTY && !values['no-browser']) {
        const opened = await launchProductBrowser(session.url);
        if (!opened)
          process.stderr.write(
            values.locale === 'en'
              ? `The browser could not be opened automatically. clinx is running at ${session.url}\n`
              : `浏览器未能自动打开，clinx 已在运行：${session.url}\n`,
          );
      }
      try {
        await session.owner.closed;
      } finally {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
      }
      return process.exitCode === 3 ? 3 : 0;
    } else if (command === 'workspace') {
      result =
        sub === 'export'
          ? await exportWorkspaceDefinition(root)
          : sub === 'preview'
            ? await previewWorkspaceDefinition(
                root,
                await readInput(required(values.file, '--file')),
              )
            : await applyWorkspaceDefinition(
                root,
                await readInput(required(values.file, '--file')),
              );
    } else if (command === 'status') {
      result = await status(root, sub, page);
    } else if (command === 'delivery') {
      result = await delivery(root, required(sub, 'task ID'), {
        ...(values.receipt === undefined ? {} : { receipt: values.receipt }),
        ...(values.claim === undefined ? {} : { claim: values.claim }),
        ...(values.to === undefined ? {} : { to: values.to }),
        ...(values.locale === undefined ? {} : { locale: values.locale as 'en' | 'zh-CN' }),
      });
    } else if (command === 'activity') {
      for (const name of ['root', 'file', 'apply', 'digest'])
        if (tokens.filter((token) => token.kind === 'option' && token.name === name).length > 1)
          throw new CliError(
            'USAGE',
            'Use --' + name + ' only once',
            'Select one exact local activity request.',
          );
      if (sub === 'status') result = await activityReport(root, extra);
      else {
        if ((values.apply === true) !== (values.digest !== undefined))
          throw new CliError(
            'USAGE',
            'Apply requires one exact reviewed digest.',
            'Preview first, then use --apply --digest HASH.',
          );
        const input = await readInput(required(values.file, '--file'));
        result =
          sub === 'configure'
            ? await configureActivity(root, input, values.digest)
            : await captureActivity(root, input, values.digest);
      }
    } else if (command === 'metrics') {
      result = await metrics(root, sub);
    } else if (command === 'inspect') {
      result = await inspect(root);
    } else if (command === 'init') {
      const agent = values.agent;
      if (agent !== undefined && agent !== 'codex' && agent !== 'generic')
        throw new CliError(
          'USAGE',
          '--agent must be codex or generic',
          'Run clinx init --help for placement and discovery details.',
        );
      result = await init(root, agent, values.apply ?? false);
    } else if (command === 'skill') {
      result = await manageSkill(
        root,
        sub as 'status' | 'update' | 'remove',
        values.apply ?? false,
      );
    } else if (command === 'resources') {
      result = resources();
    } else if (command === 'example') {
      result =
        sub === 'list'
          ? exampleCatalog.map(({ path: _path, ...example }) => example)
          : await copyExample(required(extra, 'example name'), required(values.to, '--to'));
    } else if (key === 'task sessions') {
      if (values['claude-sdk'] !== undefined && values.host !== 'claude')
        throw new CliError(
          'USAGE',
          '--claude-sdk is for Claude session discovery.',
          'Select --host claude.',
        );
      result = await listHostSessions(
        root,
        required(extra, 'task ID'),
        {
          host: required(values.host, '--host'),
          ...(values.source ? { source: values.source } : {}),
          ...(values.after ? { cursor: values.after } : {}),
        },
        values['claude-sdk'] === undefined ? {} : { claudeSdk: resolve(values['claude-sdk']) },
      );
    } else if (key === 'task host-operation') {
      result = await inspectHostContinuation(
        root,
        required(extra, 'task ID'),
        required(values.record, '--record'),
      );
    } else if (key === 'task continue') {
      const taskId = required(extra, 'task ID');
      const options = {
        host: required(values.host, '--host'),
        session: required(values.session, '--session'),
        ...(values.source ? { source: values.source } : {}),
        ...(values.record === undefined ? {} : { id: values.record }),
        ...(values.digest === undefined ? {} : { expectedDigest: values.digest }),
        ...(values.focus === undefined ? {} : { focus: values.focus }),
        ...(values.purpose === undefined ? {} : { purpose: values.purpose }),
        ...(values.investigation === undefined
          ? {}
          : { investigation: JSON.parse(values.investigation) }),
        ...(values['investigation-previous'] === undefined
          ? {}
          : { investigationPrevious: JSON.parse(values['investigation-previous']) }),
        ...(values['requirement-investigation'] === undefined
          ? {}
          : { requirementInvestigation: JSON.parse(values['requirement-investigation']) }),
        ...(values.feedback === undefined ? {} : { feedback: values.feedback }),
        ...(values['feedback-selection'] === undefined
          ? {}
          : { feedbackSelection: JSON.parse(values['feedback-selection']) }),
        ...(values.scenario === undefined ? {} : { scenario: values.scenario }),
        ...(values['work-item'] === undefined ? {} : { workItem: JSON.parse(values['work-item']) }),
        ...(values.verification === undefined
          ? {}
          : { verification: JSON.parse(values.verification) }),
        ...(values.locale === undefined ? {} : { locale: values.locale as 'en' | 'zh-CN' }),
      };
      if (values.run) {
        if (json)
          throw new CliError(
            'USAGE',
            'Interactive host output cannot use --json',
            'Inspect task host-operation with --json after the native session exits.',
          );
        const resumed = await continueInHost(root, taskId, {
          ...options,
          id: required(values.record, '--record'),
          expectedDigest: required(values.digest, '--digest'),
          launchDigest: required(values['launch-digest'], '--launch-digest'),
        });
        result = resumed;
        exit =
          resumed.result?.state === 'exited' &&
          resumed.result.exitCode === 0 &&
          !resumed.continuationIssue
            ? 0
            : 2;
      } else result = await prepareHostContinuation(root, taskId, options);
    } else if (key === 'task handoff') {
      result = await taskHandoff(root, required(extra, 'task ID'), {
        ...(values.focus === undefined ? {} : { focus: values.focus }),
        ...(values.purpose === undefined ? {} : { purpose: values.purpose }),
        ...(values.investigation === undefined
          ? {}
          : { investigation: JSON.parse(values.investigation) }),
        ...(values['investigation-previous'] === undefined
          ? {}
          : { investigationPrevious: JSON.parse(values['investigation-previous']) }),
        ...(values['requirement-investigation'] === undefined
          ? {}
          : { requirementInvestigation: JSON.parse(values['requirement-investigation']) }),
        ...(values.feedback === undefined ? {} : { feedback: values.feedback }),
        ...(values['feedback-selection'] === undefined
          ? {}
          : { feedbackSelection: JSON.parse(values['feedback-selection']) }),
        ...(values.scenario === undefined ? {} : { scenario: values.scenario }),
        ...(values['work-item'] === undefined ? {} : { workItem: JSON.parse(values['work-item']) }),
        ...(values.verification === undefined
          ? {}
          : { verification: JSON.parse(values.verification) }),
        ...(values.locale === undefined ? {} : { locale: values.locale as 'en' | 'zh-CN' }),
      });
    } else if (key === 'task list') {
      result = await listTasks(root, page);
    } else if (key === 'task show') {
      result = await showTask(root, required(extra, 'task ID'), page);
    } else if (key === 'task revision-recover') {
      const id = required(extra, 'task ID');
      if ((values.apply === true) !== (values.digest !== undefined))
        throw new CliError(
          'USAGE',
          'Apply requires the exact reviewed --digest.',
          'Preview task revision-recover first.',
        );
      result = values.apply
        ? await applyTaskRevisionRecovery(root, id, required(values.digest, '--digest'))
        : await previewTaskRevisionRecovery(root, id);
    } else if (key === 'task revision-receipt') {
      result = await inspectTaskRevisionReceipt(
        root,
        required(extra, 'task ID'),
        required(values.record, '--record'),
      );
    } else if (command === 'candidate') {
      const id = required(extra, 'task ID');
      if (sub === 'producer')
        result =
          values.delivery === undefined
            ? await candidateProducer(root, id, required(values.record, '--record'))
            : await candidateGoalProducer(
                root,
                id,
                required(values.delivery, '--delivery'),
                values.turn,
              );
      else if (sub === 'add')
        result = await saveCandidate(root, id, await readInput(required(values.file, '--file')));
      else if (sub === 'observe')
        result = await saveCandidateObservation(
          root,
          id,
          await readInput(required(values.file, '--file')),
        );
      else if (sub === 'observations')
        result = values.record
          ? await readCandidateObservation(root, id, values.record)
          : await listCandidateObservations(root, id, {
              limit: values.limit === undefined ? 20 : Number(values.limit),
            });
      else
        result = values.record
          ? await readCandidate(root, id, values.record)
          : await listCandidates(root, id, {
              limit: values.limit === undefined ? 20 : Number(values.limit),
            });
    } else if (key === 'evidence list') {
      result = await listEvidence(root, required(extra, 'task ID'), values.record);
    } else if (command === 'feedback') {
      const id = required(extra, 'task ID');
      if (sub === 'list') result = await listFeedback(root, id, values.record);
      else if (sub === 'handoff')
        result = await feedbackHandoff(root, id, required(values.record, '--record'), {
          ...(values.locale === undefined ? {} : { locale: values.locale as 'en' | 'zh-CN' }),
        });
      else if (sub === 'add')
        result = await addFeedback(root, id, await readInput(required(values.file, '--file')));
      else
        result = await updateFeedback(
          root,
          id,
          required(values.record, '--record'),
          await readInput(required(values.file, '--file')),
        );
    } else {
      const p = await openWorkspace(root);
      if (command === 'validate') {
        const task = sub ? await readTask(p, sub) : null;
        await sourceRoots(p.root, {
          ...p.config,
          sources: task ? taskSources(p, task.task) : p.config.sources,
        });
        result = {
          valid: true,
          workspace: p.config.name,
          task: task?.task.id ?? null,
          note: 'Structure and references validated; not semantic correctness or command availability',
        };
      } else if (command === 'context') {
        result = await context(
          p,
          required(sub, 'task ID'),
          values.focus !== undefined ? focusSchema.parse(values.focus) : undefined,
        );
      } else if (command === 'evidence') {
        result = await addEvidence(
          p,
          required(extra, 'task ID'),
          await readInput(required(values.file, '--file')),
        );
      } else if (command === 'task') {
        const input = await readInput(required(values.file, '--file'));
        if (sub === 'add') result = await addTask(p, input);
        else if (sub === 'revise')
          result = await reviseTask(
            p,
            required(extra, 'task ID'),
            input,
            required(values.reason, '--reason'),
          );
        else result = await checkpoint(p, required(extra, 'task ID'), input);
      } else if (command === 'verify' || command === 'reconcile') {
        const id = required(sub, 'task ID');
        if (command === 'reconcile') {
          const receipt = required(values.receipt, '--receipt');
          // An explicitly selected workspace may itself be a filesystem alias.
          // Normalize only its lexical prefix; boundedPath still rejects symlinks
          // and escapes inside the canonical workspace.
          const receiptPath =
            isAbsolute(receipt) && inside(root, resolve(receipt))
              ? relative(root, resolve(receipt))
              : receipt;
          const verdict = await reconcile(p, id, receiptPath, values.claim);
          result = { verdict };
          exit = verdict.decision === 'supported' ? 0 : verdict.decision === 'failed' ? 1 : 2;
        } else if (values.run) {
          const run =
            values.work === undefined
              ? await verify(
                  p,
                  id,
                  values.claim,
                  values['allow-external'],
                  values.candidate === undefined ? {} : { candidate: JSON.parse(values.candidate) },
                )
              : await verifyFromWork(
                  p.root,
                  id,
                  values.work,
                  values.claim,
                  values['allow-external'],
                  values.candidate === undefined ? undefined : JSON.parse(values.candidate),
                );
          result = run;
          exit =
            run.verdict.decision === 'supported' ? 0 : run.verdict.decision === 'failed' ? 1 : 2;
        } else result = await previewChecks(p, id, values.claim);
      }
    }
    process.stdout.write(
      json
        ? `${JSON.stringify(result, null, 2)}\n`
        : renderResult(key, root, result, values.locale as 'en' | 'zh-CN' | undefined),
    );
    return exit;
  } catch (error) {
    const detail = errorResult(error, Object.hasOwn(commands, key) ? key : '');
    process.stderr.write(json ? `${JSON.stringify(detail)}\n` : renderError(detail));
    return 3;
  }
}
