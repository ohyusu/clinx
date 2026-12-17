import { livePatch, offlinePatch } from './patch-command.js';
import { scopeSummary } from './context/decision.js';
import { qualificationCommand } from './qualification/commands.js';
import type { SiteOptions } from './delivery/site-options.js';
import { deliveryCommand, deliveryHelp } from './delivery/commands.js';
import { operationsCommand } from './operations/commands.js';
import { lstatSync, writeFileSync } from 'node:fs';
import { packageReturn } from './return.js';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { commandHelp } from './commands.js';
import {
  assessmentText,
  attentionText,
  projectsText,
  draftText,
  errorDetails,
  render,
  trialText,
} from './output.js';
import { z } from 'zod';
import { contextCommand } from './context/commands.js';
import { skillsCommand } from './skills/commands.js';
import { executionCommand } from './execution/commands.js';
import { deviceCommand } from './device/commands.js';
import { evaluationCommand } from './evaluation/commands.js';
import { outcomesCommand } from './outcomes/commands.js';
import { captureBuild, readJson } from './evidence.js';
import { linkArguments } from './linked.js';
import { previewProbe, runProbe } from './probe.js';
import { briefCommand, readBrief } from './brief-command.js';
import { assess } from './inspect.js';
import { sessionNote } from './session.js';
import { rehearsal } from './context/rehearsal.js';
import { decide } from './context/decision.js';
import { handoff, repairHandoff } from './handoff.js';
import { share } from './share.js';
import { TeamClient } from './remote.js';
import { ListFilter, Workspace } from './task.js';
import { prepareCommand, submission } from './prepare.js';
import { runRevisit } from './revisit/server.js';
import { artifactCommand } from './artifact-command.js';
import { memberImpact } from './storage/impact.js';
import { Role, Id, Command, Feedback, RuleChoice, ScopeLimit, RequestedResult } from './schema.js';
import { checkRevision, reviseFromBrief } from './context/requirements.js';
import { draftGoal, addRegressions } from './status.js';
import { evaluate } from './evaluation/service.js';
import { LocalDatabase, TeamDatabase, type Database } from './storage/database.js';
import { identityFile } from './storage/identity.js';
import { initPersonal, initTeam, setMember, type Access } from './storage/access.js';
import { ensure, Fault } from './identity.js';
import { serve } from './server.js';
import {
  bindProject,
  forgetProject,
  projectList,
  selectProject,
  type ProjectSelection,
} from './projects.js';

class Args {
  constructor(public rest: string[]) {}
  take(flag: string, optional = false) {
    const index = this.rest.indexOf(flag);
    if (index < 0) {
      if (optional) return '';
      throw new Fault('INPUT', 'Missing ' + flag);
    }
    const value = this.rest[index + 1];
    ensure(value && !value.startsWith('--'), 'INPUT', 'Missing value for ' + flag);
    this.rest.splice(index, 2);
    return value;
  }
  many(flag: string) {
    const list: string[] = [];
    while (this.rest.includes(flag)) list.push(this.take(flag));
    return list;
  }
  end(n = 0) {
    ensure(
      this.rest.length === n && this.rest.every((v) => !v.startsWith('--')),
      'INPUT',
      'Unexpected or missing arguments. See clinx help.',
    );
    return this.rest;
  }
}
async function dispatch(argv: string[], json: boolean) {
  const [cmd = '', ...rest] = argv;
  const usage = commandHelp(argv);
  if (usage !== undefined) return usage;
  if (cmd === '--version')
    return (
      (await readJson(fileURLToPath(new URL('../package.json', import.meta.url)))) as {
        version: string;
      }
    ).version;
  if (cmd === 'patch' && !rest.includes('--work')) return offlinePatch(rest);
  const home = resolve(process.env.CLINX_HOME || join(homedir(), '.clinx'));
  const args = new Args(rest);
  if (cmd === 'rehearse') {
    const path = args.take('--path', true);
    const [topic] = args.end(1);
    const trial = rehearsal(RuleChoice.shape.topic.parse(topic));
    const selected = path ? trial.paths.find((p) => p.id === path) : trial.paths[0];
    ensure(selected, 'INPUT', 'Choose --path ' + trial.paths.map((p) => p.id).join(' or '));
    if (!json) return trialText(trial, selected.id);
    return path ? { ...trial, paths: [selected] } : trial;
  }
  if (cmd === 'prepare') {
    const file = args.take('--from'),
      request = Id.parse(args.take('--request'));
    const project = args.take('--project', true);
    const operations = ['reply', 'deliver', 'manual', 'feedback', 'close', 'review'] as const;
    const selected = operations.filter((k) => rest.includes('--' + k));
    ensure(selected.length === 1, 'INPUT', 'Choose one action. See clinx help prepare.');
    const type = selected[0]!;
    const value = args.take('--' + type);
    const reason = type === 'close' ? args.take('--reason') : '';
    const event = type === 'close' ? args.take('--event') : '';
    args.end();
    if (type === 'close')
      ensure(
        /^[1-9][0-9]*$/.test(event) && Number.isSafeInteger(Number(event)),
        'INPUT',
        'Enter the event number you verified',
      );
    const snapshot = await readJson(file, 32 * 1024 * 1024);
    return prepareCommand(
      snapshot,
      request,
      type,
      type === 'close' ? { issueId: value, reason, event: Number(event) } : await readJson(value),
      project || undefined,
    );
  }
  if (cmd === 'brief') return briefCommand(rest, json);
  if (cmd === 'context') return contextCommand(rest);
  const show = (api: Workspace | TeamClient) => {
    const issue = args.take('--feedback', true);
    const [id] = args.end(1);
    return issue ? api.feedback(id!, issue) : api.result(id!);
  };
  const personalOnly = () =>
    ensure(
      !process.env.CLINX_DATABASE_URL && !process.env.CLINX_TEAM_ORIGIN && !process.env.CLINX_TOKEN,
      'LOCAL_ONLY',
      'Use personal project links without team credentials',
    );
  const assessment = async (binding?: { state: string; project: string; required: boolean }) => {
    const file = args.take('--brief', true);
    const limit = args.take('--limit', true);
    const requested = args.take('--result', true);
    const roots = args.many('--root');
    const [goal] = args.end(1);
    const scope = binding
      ? await selectProject(
          binding.state,
          binding.project,
          roots,
          binding.required || !roots.length,
        )
      : undefined;
    const result = await assess({
      goal: goal!,
      ...(limit ? { limit: ScopeLimit.parse(limit) } : {}),
      ...(requested ? { result: RequestedResult.parse(requested) } : {}),
      roots: scope?.roots ?? (roots.length ? roots : [process.cwd()]),
      brief: file ? await readBrief(file) : undefined,
    });
    if (scope) {
      await scope.check();
      ensure(
        result.sources.length === scope.view.roots.length &&
          result.sources.every((r, i) => r.id === scope.view.roots[i]?.id),
        'SOURCE_CHANGED',
        'The selected engineering scope changed while reading',
        409,
      );
    }
    return result;
  };
  const revisionDraft = async (api: TeamClient | Workspace) => {
    const id = Id.parse(args.take('--revise'));
    const file = args.take('--brief');
    const requestId = Id.parse(args.take('--request'));
    const reason = args.take('--reason');
    args.end();
    const brief = await readBrief(file);
    const user = await api.me();
    const { work } = await api.result(id);
    checkRevision(work, user);
    const { draft, impact } = reviseFromBrief(work, brief);
    const command = Command.parse({
      type: 'revise',
      work: id,
      expected: work.seq,
      goal: draft,
      reason,
      requestId,
    });
    return json ? command : { impact, command };
  };
  if (cmd === 'assess') {
    const index = rest.indexOf('--session');
    ensure(
      index < 0 || !rest.includes('--brief'),
      'SESSION_BRIEF',
      'Review selected material separately. Omit --session.',
    );
    if (index >= 0) rest.splice(index, 1);
    const selected = args.take('--project', true);
    if (selected) personalOnly();
    const result = await assessment(
      selected
        ? {
            state: resolve(args.take('--state', true) || home),
            project: Id.parse(selected),
            required: true,
          }
        : undefined,
    );
    if (index >= 0) {
      const note = sessionNote(result, selected || undefined);
      return json ? note : note.text;
    }
    if (json) return selected ? { ...result, project: selected } : result;
    if (result.trial)
      return (
        (selected ? '本机项目  ' + selected + '\n' : '') + assessmentText(result, result.trial)
      );
    return {
      ...(selected ? { project: selected } : {}),
      goal: result.goal,
      ...(result.brief ? { brief: result.brief } : {}),
      mode: result.mode,
      projectState: result.projectState,
      scope: scopeSummary(result.intent.scope),
      next: result.next,
      questions: result.intent.questions,
      sources: result.sources,
      suggestions: result.suggestions.slice(0, 3),
      cases: result.cases,
      checks: result.checks,
      gaps: result.gaps,
    };
  }
  if (cmd === 'capture') {
    const root = args.take('--root'),
      links = linkArguments(args.many('--link')),
      file = args.take('--file'),
      key = args.take('--return-to', true),
      save = args.take('--save', true);
    args.end();
    ensure(!save || key, 'INPUT', 'Use --save with a return key from a developer handoff.');
    const content = await captureBuild(root, await readJson(file), links);
    if (!key) return content;
    const packet = packageReturn(key, content);
    if (!save) return packet;
    const data = JSON.stringify(packet, null, 2) + '\n';
    ensure(
      Buffer.byteLength(data) <= 1024 * 1024,
      'SIZE',
      'Reduce the return file to 1 MiB or less',
    );
    writeFileSync(save, data, { flag: 'wx', mode: 0o600, flush: true });
    return { file: save, key, digest: packet.digest, submitted: false };
  }
  if (cmd === 'qualify') return qualificationCommand(rest);
  if (cmd === 'ops') return operationsCommand(rest);
  if (cmd === 'outcomes') return outcomesCommand(rest);
  const custom = rest.indexOf('--state');
  const state = custom !== -1 ? resolve(rest[custom + 1] ?? home) : home;
  for (const dir of new Set([home, state])) {
    ensure(
      !lstatSync(join(dir, '.clinx-recovery'), { throwIfNoEntry: false }),
      'RECOVERY',
      'Review recovered operations before opening the workspace',
    );
  }
  if (cmd === 'skills') return skillsCommand(rest);
  if (cmd === 'deliver' && (!rest.length || rest[0] === 'help' || rest[0] === '--help'))
    return deliveryHelp;
  if (cmd === 'execution') return executionCommand(rest);
  if (cmd !== 'device') args.take('--state', true);
  if (cmd === 'project') {
    personalOnly();
    const action = rest.shift();
    if (action === 'list') {
      const paths = rest.indexOf('--paths');
      if (paths >= 0) rest.splice(paths, 1);
      args.end();
      const value = projectList(state, paths >= 0);
      return json ? value : projectsText(value.items, custom !== -1);
    }
    if (action === 'bind') {
      const roots = args.many('--root');
      const replace = args.take('--replace', true);
      const [project] = args.end(1);
      const value = await bindProject(state, Id.parse(project), roots, replace || undefined);
      return json ? value : projectsText([value], custom !== -1);
    }
    if (action === 'forget') {
      const version = args.take('--expect');
      return forgetProject(state, Id.parse(args.end(1)[0]), version);
    }
    throw new Fault('INPUT', 'See clinx project help.');
  }
  if (cmd === 'share') {
    const project = Id.parse(args.take('--project', true) || 'local');
    const file = args.take('--file'),
      approve = args.take('--approve', true);
    args.end();
    ensure(
      !process.env.CLINX_DATABASE_URL && !process.env.CLINX_TEAM_ORIGIN,
      'SCOPE',
      'Use the local source with the explicit destination in the share file',
    );
    ensure(
      lstatSync(join(state, 'workspace.sqlite'), { throwIfNoEntry: false })?.isFile(),
      'NOT_FOUND',
      'No local workspace',
    );
    const db = new LocalDatabase(state);
    try {
      return await share(
        new Workspace(db, project, { mode: 'personal' }),
        await readJson(file),
        approve,
        process.env.CLINX_TOKEN,
      );
    } finally {
      await db.close();
    }
  }
  if (cmd === 'device' && (!rest.length || ['help', '--help', 'status'].includes(rest[0]!)))
    return deviceCommand(rest);
  if (
    cmd === 'evaluate' &&
    (!rest.length || ['baseline', 'grade', 'help', '--help'].includes(rest[0]!))
  )
    return evaluationCommand(rest);
  if (
    ![
      'deliver',
      'artifact',
      'draft',
      'start',
      'serve',
      'team',
      'list',
      'attention',
      'show',
      'patch',
      'handoff',
      'history',
      'receipt',
      'apply',
      'manual',
      'probe',
      'evaluate',
      'device',
    ].includes(cmd)
  )
    throw new Fault('INPUT', 'Unknown command. See clinx help.');
  const teamAction = cmd === 'team' ? rest.shift() : undefined;
  const remote = process.env.CLINX_TEAM_ORIGIN;
  const shared = cmd === 'team' || Boolean(process.env.CLINX_DATABASE_URL || remote);
  if (
    (cmd === 'deliver' ||
      ((cmd === 'serve' || teamAction === 'serve') &&
        (rest.includes('--delivery-profile') || rest.includes('--connect-site')))) &&
    (shared || process.env.CLINX_TOKEN)
  )
    throw new Fault(
      'LOCAL_ONLY',
      'Use a personal workspace without team credentials for an autonomous delivery',
    );
  if (cmd === 'artifact')
    ensure(shared, 'SCOPE', 'Use the team service or the authorized team operator connection');
  const requested = args.take('--project', !shared);
  const inspectPatch = cmd === 'patch' ? livePatch(rest) : undefined;
  let project = Id.parse(requested || 'local');
  const readAttention = async (api: Workspace | TeamClient) => {
    const after = args.take('--after', true);
    args.end();
    const page = await api.attention({ after });
    return json ? page : attentionText(page, project);
  };
  const connection = process.env.CLINX_DATABASE_URL;
  const handoffRequest =
    cmd === 'handoff'
      ? {
          audience: z.enum(['builder', 'reviewer']).parse(args.take('--as')),
          issue: args.take('--issue', true),
          work: Id.parse(args.end(1)[0]),
        }
      : undefined;
  if (handoffRequest?.issue) {
    ensure(handoffRequest.audience === 'builder', 'AUDIENCE', 'Use --issue only with --as builder');
    Id.parse(handoffRequest.issue);
  }
  async function readHandoff(
    api: TeamClient | Workspace,
    request: NonNullable<typeof handoffRequest>,
  ) {
    const result = await api.result(request.work);
    // Work and candidate are checked by TeamClient. Also verify the fields
    // used to count outstanding reports before preparing a handoff.
    const { issues, complete } = z
      .object({ issues: z.array(Feedback.strip()), complete: z.boolean() })
      .parse(result);
    const input = { work: result.work, content: result.content, issues, complete };
    const preview = request.issue
      ? repairHandoff(input, request.issue)
      : handoff(input, request.audience);
    return json ? preview : preview.text;
  }
  // Parse and check a new draft before opening storage or contacting a team.
  const draftInput = async () => {
    const selected = args.many('--with-regression');
    const rule = args.take('--rule', true);
    const path = args.take('--path', true);
    const file = args.take('--choice', true);
    ensure(
      !file || (!rule && !path),
      'INPUT',
      'Use --choice alone or --rule with an optional --path',
    );
    ensure(!path || rule, 'INPUT', 'Supply --rule with --path');
    ensure(rule !== 'skip' || !path, 'INPUT', 'Use --rule skip without --path');
    const analysis = await assessment(
      !shared && requested ? { state, project, required: false } : undefined,
    );
    if (!rule && !file) return { analysis, selected };
    const trial = analysis.trial;
    ensure(trial, 'RULE_TOPIC', 'No rule was suggested for this goal. Check clinx assess first.');
    if (rule === 'skip') return { analysis, selected, skip: true };
    const choice = RuleChoice.parse(
      file
        ? await readJson(file, 32768)
        : {
            topic: trial.topic,
            option: rule,
            path: path || trial.paths[0]!.id,
          },
    );
    ensure(choice.topic === trial.topic, 'RULE_TOPIC', 'Choose a rule for ' + trial.topic);
    try {
      decide(choice);
    } catch (error) {
      throw new Fault('INPUT', error instanceof Error ? error.message : 'Invalid rule choice');
    }
    return { analysis, selected, choice };
  };
  const proposal = cmd === 'draft' && !rest.includes('--revise') ? await draftInput() : undefined;
  const draft = async (
    api: TeamClient | Workspace,
    suggest: (goal: string) => Promise<unknown>,
  ) => {
    if (!proposal) return revisionDraft(api);
    const { analysis, selected, choice, skip } = proposal;
    const original = draftGoal(analysis, await api.me(), !shared, choice);
    if (skip) delete original.pendingRule;
    const goal = selected.length
      ? addRegressions(original, selected, await suggest(original.detail))
      : original;
    return !json && analysis.trial ? draftText(goal) : goal;
  };
  if (remote) {
    ensure(
      !connection,
      'CONNECTION',
      'Choose a remote team service or a direct operator connection',
    );
    const client = new TeamClient(remote, project, process.env.CLINX_TOKEN ?? '');
    if (handoffRequest) return readHandoff(client, handoffRequest);
    if (cmd === 'evaluate')
      return evaluationCommand(rest, (action, input) => client.evaluate(action, input));
    if (cmd === 'artifact')
      return rest[0] === 'revisit'
        ? runRevisit(client, rest, json)
        : artifactCommand(client, rest, remote);
    if (inspectPatch) return inspectPatch(client, project);
    if (cmd === 'show') return show(client);
    if (cmd === 'attention') return readAttention(client);
    if (cmd === 'receipt') return client.receipt(args.end(1)[0]!);
    if (cmd === 'list') {
      const after = args.take('--after', true),
        filter = ListFilter.parse(args.take('--filter', true) || 'all');
      args.end();
      return client.list({ after, filter });
    }
    if (cmd === 'history') {
      const after = Number(args.take('--after', true) || 0);
      return client.history(args.end(1)[0]!, after);
    }
    if (cmd === 'draft') return draft(client, (goal) => client.evaluate('suggest', goal));
    if (cmd === 'start' || cmd === 'manual' || cmd === 'apply') {
      const file = args.take('--file');
      if (cmd === 'start') {
        const requestId = args.take('--request');
        const [work] = args.end(1);
        return client.apply({
          type: 'open',
          expected: 0,
          work,
          requestId,
          goal: await readJson(file),
        });
      }
      args.end();
      return client.apply(submission(await readJson(file), project, cmd), cmd === 'manual');
    }
    throw new Fault(
      'UNSUPPORTED',
      'Use a team member command. No operator actions or tool launches over the team protocol.',
    );
  }
  if (shared) ensure(connection, 'CONNECTION', 'Set CLINX_DATABASE_URL for team storage');
  const readOnlyDelivery = cmd === 'deliver' && rest[0] === 'recovery';
  if (
    (inspectPatch ||
      handoffRequest ||
      readOnlyDelivery ||
      (cmd === 'serve' && rest.includes('--work'))) &&
    !shared
  )
    ensure(
      lstatSync(join(state, 'workspace.sqlite'), { throwIfNoEntry: false })?.isFile() &&
        lstatSync(join(state, identityFile('root')), { throwIfNoEntry: false })?.isFile(),
      'NOT_FOUND',
      'No local workspace',
    );
  let selection: ProjectSelection | undefined;
  let site: SiteOptions | undefined;
  let localWork = '',
    localProfile = '',
    localPort = 0;
  if (cmd === 'serve' && !shared) {
    const roots = args.many('--root');
    localProfile = args.take('--delivery-profile', true);
    if (localProfile)
      ensure(roots.length, 'SCOPE', 'Specify --root explicitly for a delivery profile');
    const address = args.take('--connect-site', true);
    if (address) {
      ensure(
        roots.length && !localProfile,
        'SCOPE',
        'Use explicit --root directories and choose one of --connect-site or --delivery-profile.',
      );
      site = {
        site: address,
        apiPath: args.take('--check-api', true) || undefined,
        reference: args.take('--reference-site', true) || undefined,
        host: z.enum(['command', 'codex', 'claude']).parse(args.take('--host')),
        executable: args.take('--executable'),
        browser: args.take('--browser'),
        editor: args.take('--editor', true) || undefined,
        config: args.take('--site-config', true) || 'package.json',
        save: args.take('--save-profile', true) || undefined,
      };
    }
    localWork = args.take('--work', true);
    if (localWork) Id.parse(localWork);
    localPort = z
      .int()
      .min(0)
      .max(65535)
      .parse(Number(args.take('--port', true) || 0));
    const binding = args.take('--binding', true);
    args.end();
    if (binding) ensure(requested, 'INPUT', 'Specify the project for this binding');
    selection = await selectProject(state, requested || undefined, roots, !!binding);
    if (binding)
      ensure(
        binding === selection.version,
        'PROJECT_CHANGED',
        'Review clinx project list and select the same --state directory.',
        409,
      );
    project = selection.project;
  }
  const db: Database = shared
    ? await TeamDatabase.open(connection!, teamAction === 'init')
    : new LocalDatabase(state);
  try {
    if (!shared && !inspectPatch && !handoffRequest && !readOnlyDelivery && !localWork)
      await initPersonal(db, project);
    const access: Access = shared
      ? { mode: 'team', token: process.env.CLINX_TOKEN ?? '' }
      : { mode: 'personal' };
    const api = new Workspace(db, project, access);
    if (inspectPatch) return await inspectPatch(api, project);
    if (handoffRequest) return await readHandoff(api, handoffRequest);
    if (cmd === 'artifact') {
      ensure(db instanceof TeamDatabase, 'SCOPE', 'Team storage required');
      if (rest[0] === 'revisit') return await runRevisit(api, rest, json);
      return await artifactCommand(api, rest, await db.destination());
    }
    if (cmd === 'team' && teamAction !== 'serve') {
      const actor = args.take('--actor');
      if (teamAction === 'impact') {
        const after = args.take('--after', true);
        args.end();
        return await memberImpact(db, project, access, actor, after);
      }
      if (teamAction === 'init') {
        args.end();
        return { project, actor, epoch: 1, token: await initTeam(db, project, actor) };
      }
      ensure(
        teamAction === 'member' || teamAction === 'revoke',
        'INPUT',
        'See clinx team commands',
      );
      const grants =
        teamAction === 'member'
          ? args
              .take('--roles')
              .split(',')
              .map((v) => Role.parse(v))
          : [];
      const epoch = Number(args.take('--epoch'));
      const work = teamAction === 'member' ? args.take('--work', true) : '';
      const expires = teamAction === 'member' ? args.take('--expires', !work) : '';
      ensure(!work || expires, 'INPUT', 'Work grants require a future expiry');
      const limit = work ? { work, expiresAt: Number(expires) } : undefined;
      args.end();
      return await setMember(
        db,
        project,
        access,
        actor,
        grants,
        epoch,
        limit,
        !work && expires ? Number(expires) : undefined,
      );
    }
    if (cmd === 'serve' || teamAction === 'serve') {
      const supports = teamAction === 'serve' ? rest.indexOf('--artifacts') : -1;
      if (supports >= 0) rest.splice(supports, 1);
      const work = localWork;
      const profile = localProfile;
      const port = shared ? Number(args.take('--port', true) || 0) : localPort;
      args.end();
      const server = await serve({
        db,
        project,
        team: shared,
        artifacts: supports >= 0,
        ...(profile ? { delivery: { scope: state, profile } } : {}),
        ...(site ? { site } : {}),
        ...(selection
          ? { personal: { state, selection, ...(work ? { work: Id.parse(work) } : {}) } }
          : {}),
        port,
        ...(!shared ? { library: join(state, 'skills') } : {}),
        ...(shared && process.env.CLINX_PUBLIC_ORIGIN
          ? { publicOrigin: process.env.CLINX_PUBLIC_ORIGIN }
          : {}),
      });
      process.stdout.write(
        render(json ? { url: server.url, port: server.port } : server.url, json) + '\n',
      );
      await new Promise<void>((done) => {
        const stop = () => {
          process.removeListener('SIGINT', stop);
          process.removeListener('SIGTERM', stop);
          done();
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
      });
      await server.close();
      return undefined;
    }
    if (cmd === 'deliver') return await deliveryCommand(rest, api, state);
    if (cmd === 'device') return await deviceCommand(rest, api);
    if (cmd === 'evaluate') return await evaluationCommand(rest, { db, project, access });
    if (cmd === 'draft')
      return await draft(api, (goal) => evaluate({ db, project, access }, 'suggest', goal));
    if (cmd === 'start') {
      const file = args.take('--file'),
        requestId = args.take('--request');
      const [work] = args.end(1);
      return await api.apply({
        type: 'open',
        expected: 0,
        work,
        requestId,
        goal: await readJson(file),
      });
    }
    if (cmd === 'attention') return await readAttention(api);
    if (cmd === 'show') return await show(api);
    if (cmd === 'history') {
      const after = Number(args.take('--after', true) || 0);
      return await api.history(args.end(1)[0]!, after);
    }
    if (cmd === 'receipt') return await api.receipt(args.end(1)[0]!);
    if (cmd === 'list') {
      const after = args.take('--after', true),
        filter = ListFilter.parse(args.take('--filter', true) || 'all');
      args.end();
      return await api.list({ after, filter });
    }
    const file = args.take('--file');
    if (cmd === 'probe') {
      const approval = args.take('--approve', true);
      const request = approval ? args.take('--request') : '';
      args.end();
      const input = await readJson(file);
      if (!approval) return await previewProbe(api, input, process.env.CLINX_BROWSER_EXECUTABLE);
      return await runProbe(api, input, approval, request, process.env.CLINX_BROWSER_EXECUTABLE);
    }
    args.end();
    if (cmd === 'manual')
      return await api.observe(submission(await readJson(file), project, cmd), 'manual');
    return await api.apply(submission(await readJson(file), project, 'apply'));
  } finally {
    await db.close();
  }
}
export async function run(argv: string[]) {
  const json = argv.includes('--json');
  try {
    const result = await dispatch(
      argv.filter((v) => v !== '--json'),
      json,
    );
    if (result !== undefined) process.stdout.write(render(result, json) + '\n');
    if (
      commandFailed(
        argv.filter((v) => v !== '--json'),
        result,
      )
    )
      process.exitCode = 1;
  } catch (e) {
    const error = errorDetails(e);
    (json ? process.stdout : process.stderr).write(
      render(json ? { error } : error.message, json) + '\n',
    );
    process.exitCode = 1;
  }
}

export function commandFailed(argv: string[], result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const record = result as Record<string, unknown>;
  const [command, action] = argv;
  if (command === 'patch' && 'items' in record) return record.state !== 'match';
  if (command === 'context' && action === 'compare') return record.status !== 'match';
  if (command === 'device' && action === 'run') {
    const { execution, observation, receipt } = record;
    return (
      !execution ||
      typeof execution !== 'object' ||
      !('state' in execution) ||
      execution.state !== 'completed' ||
      !observation ||
      typeof observation !== 'object' ||
      !('outcome' in observation) ||
      observation.outcome !== 'pass' ||
      record.applicable !== true ||
      !receipt
    );
  }
  if (command === 'execution' && action === 'inspect-host')
    return record.queryState !== 'completed';
  if (command === 'execution' && action === 'run-plan')
    return (
      record.processesCompleted !== true ||
      !Array.isArray(record.blocked) ||
      record.blocked.length > 0
    );
  if (command === 'execution' && action === 'run') return record.state !== 'completed';
  if (command === 'deliver' && action === 'run')
    return record.state !== 'ready-for-review' || record.stillCurrent !== true;
  if (command === 'qualify' && action === 'verify') return record.state !== 'ready-for-review';
  if (
    record.verdict === 'failed' ||
    ['failed', 'timed-out', 'output-limit', 'unknown', 'cancelled', 'conflict', 'blocked'].includes(
      String(record.state),
    )
  )
    return true;
  if (command === 'probe' && argv.includes('--approve')) {
    const view = record.result;
    return (
      record.applicable !== true ||
      !view ||
      typeof view !== 'object' ||
      !('ready' in view) ||
      view.ready !== true
    );
  }
  return false;
}
