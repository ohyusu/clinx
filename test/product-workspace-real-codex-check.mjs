// Explicit real-provider integration check. Never run as part of node --test.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { taskHandoff } from '../dist/task-handoff.js';
import { startReview } from '../dist/review.js';

if (process.argv[2] !== '--run-real') throw new Error('Explicit --run-real is required');
const root = await realpath(await mkdtemp(join(tmpdir(), 'clinx-real-readonly-')));
const artifacts = join(
  process.cwd(),
  '.clinx/product-browser-acceptance',
  'real-codex-' + new Date().toISOString().replaceAll(':', '-'),
);
await mkdir(artifacts, { recursive: true });
const fileName = 'integration-note.txt';
const material =
  '合成项目名称：月桥六号。目标是把团队维护的公共知识与个人本地开发分开管理。团队维护共享规范和复用资料，个人保留本机代码路径与执行环境。首个交付只需要给出一段清楚的中文概括，不需要修改代码，也不需要发布任何内容。\n';
const digest = (text) => createHash('sha256').update(text).digest('hex');
const report = {
  version: 1,
  scope:
    'Real installed Codex through explicit read-only work-item planning, isolated temporary workspace and fresh native session',
  materialDelivery:
    'The service reads the sole synthetic instruction file and includes its exact original text in this work request; no autonomous disk-read claim',
  startedAt: new Date().toISOString(),
  requestCount: { hostStarts: 0, sessionCreations: 0, turnSubmissions: 0, reconciliations: 0 },
  states: [],
  result: 'not-started',
  codeFile: { name: fileName, beforeSha256: digest(material) },
  proposal: null,
  protectedInputs: null,
  cleanup: { reviewAndOwnedHostStopped: false, temporaryWorkspaceRemoved: false },
};
let review;
let token;
let phase = 'setup';
let protectedInputs;
let latest;
const nativeItems = new Map();
let nativeEventParseIssue = false;
function rememberInspection(value) {
  for (const event of value?.events ?? []) {
    if (!['item/started', 'item/completed'].includes(event.method)) continue;
    try {
      const item = JSON.parse(event.text);
      if (typeof item.id !== 'string' || typeof item.type !== 'string')
        nativeEventParseIssue = true;
      else nativeItems.set(item.id, item.type);
    } catch {
      nativeEventParseIssue = true;
    }
  }
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const safeError = (error) =>
  String(error?.message || error)
    .replace(/[a-fA-F0-9]{64}/g, '[redacted]')
    .slice(0, 1200);
function trace(stage, value) {
  report.states.push({ at: new Date().toISOString(), stage, ...value });
  console.log(JSON.stringify({ stage, ...value }));
}
async function api(path, body) {
  const response = await fetch(review.origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      Origin: review.origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(45000),
  });
  const value = await response.json();
  if (!response.ok) {
    const error = new Error(typeof value.error === 'string' ? value.error : 'HTTP request failed');
    error.status = response.status;
    throw error;
  }
  return value;
}
async function inputDigests(paths) {
  return Object.fromEntries(
    await Promise.all(paths.map(async (path) => [path, digest(await readFile(join(root, path)))])),
  );
}
async function run() {
  await writeFile(join(root, fileName), material);
  await writeFile(
    join(root, 'clinx.config.json'),
    JSON.stringify(
      {
        version: 1,
        name: 'real-readonly-integration',
        displayName: '只读集成验收',
        sources: [{ id: 'main', name: '合成说明', path: '.', inputs: [fileName] }],
        checks: [],
      },
      null,
      2,
    ),
  );
  review = await startReview(root, undefined, {
    allowTaskWrites: true,
    allowHostSetup: true,
    allowLocalHostStart: true,
  });
  token = new URLSearchParams(new URL(review.url).hash.slice(1)).get('token');
  phase = 'create-work';
  const basis = await api('/api/product/work/new');
  const task = 'readonly-' + randomUUID().slice(0, 8);
  const created = await api('/api/product/work', {
    expectedConfigDigest: basis.expectedConfigDigest,
    expectedContractDigest: null,
    intake: {
      id: task,
      locale: 'zh-CN',
      sources: ['main'],
      text: '只读集成验收\n基于唯一合成说明提出一个工作项，将其内容概括为一段中文；只提出建议，不修改文件、不运行终端命令、不访问网络。',
    },
  });
  assert.equal(created.id, task);
  protectedInputs = await inputDigests([
    fileName,
    'clinx.config.json',
    'clinx/tasks/' + task + '/contract.json',
  ]);
  report.protectedInputs = { before: protectedInputs, after: null, unchanged: false };
  const context = await taskHandoff(root, task, { purpose: 'work-items', locale: 'zh-CN' });
  report.workId = created.id;
  trace('created-work', { executed: created.executed });
  phase = 'host-start';
  const hostId = randomUUID();
  report.hostStartId = hostId;
  report.requestCount.hostStarts++;
  let connection;
  try {
    connection = await api('/api/host-connection/local', { id: hostId });
  } catch (error) {
    trace('host-start-response-unavailable', { error: safeError(error) });
    connection = await api('/api/host-connection');
  }
  trace('host-connection', {
    installation: connection.localInstallation?.state,
    localAttempt:
      connection.localAttempts?.find((item) => item.id === hostId)?.state ??
      connection.localAttempt?.state,
    enabled: connection.enabled,
    authentication: connection.authentication?.state,
    process: connection.localProcess?.state,
  });
  if (connection.authentication?.state === 'required') {
    report.result = 'needs-login';
    return;
  }
  if (!connection.enabled) {
    report.result = 'host-not-connected';
    report.issue = connection.localAttempt?.issue
      ? safeError(new Error(connection.localAttempt.issue))
      : null;
    return;
  }
  const original = await readFile(join(root, fileName), 'utf8');
  const text =
    '这是一次只读工作项提议验收。仅依据下方完整合成说明提出一个独立工作项，sources 为 ["main"]，dependsOn 为空。summary 用中文概括合成项目并提及其名称。请严格输出一个 clinx-work-items JSON 代码块，version 为 1，kind 为 clinx-work-items，taskId 为 ' +
    task +
    '，basisDigest 为 ' +
    context.digest +
    '，包含 summary、questions 和 workItems。每个 workItems 元素必须严格包含 id（小写英文标识符）、title、outcome（明确可验收的产出）、sources、dependsOn，不得使用 summary 替代 outcome，不添加其他字段。不要使用任何工具，不要读取其他文件，不要修改或创建文件，不要运行终端命令，不要访问外部系统，不要创建或采纳任务，不要调用 subagent。\n\n<original-file name="integration-note.txt">\n' +
    original +
    '</original-file>';
  phase = 'prepare-session';
  const endpoint = '/api/product/work/' + task + '/continue/preview';
  const first = await api(endpoint, { text, locale: 'zh-CN', purpose: 'work-items' });
  trace('first-preview', { state: first.state, scopes: first.scopes?.scopes?.length });
  const selectedScope = first.scopes?.scopes?.find((item) => item.source === 'main' && !item.issue);
  if (first.state !== 'needs-session' || !first.allowCreate || !selectedScope) {
    report.result = 'cannot-create-isolated-session';
    return;
  }
  const source = selectedScope.source;
  const creationInput = {
    id: randomUUID(),
    expectedDigest: first.scopes.digest,
    ...(source ? { source } : {}),
  };
  report.sessionCreationId = creationInput.id;
  const base = '/tasks/' + task + '/api';
  report.requestCount.sessionCreations++;
  let sessionRecord;
  try {
    sessionRecord = await api(base + '/host-session-creations', creationInput);
  } catch (error) {
    trace('session-response-unavailable', { error: safeError(error) });
    sessionRecord = await api(base + '/host-session-creations/' + creationInput.id);
  }
  trace('session', { state: sessionRecord.state });
  if (sessionRecord.state !== 'created' || !sessionRecord.result?.session) {
    report.result = sessionRecord.state === 'unknown' ? 'session-unknown' : 'session-not-created';
    return;
  }
  phase = 'prepare-turn';
  const prepared = await api(endpoint, {
    text,
    locale: 'zh-CN',
    purpose: 'work-items',
    session: sessionRecord.result.session,
    ...(source ? { source } : {}),
  });
  trace('prepared', { state: prepared.state });
  if (
    prepared.state !== 'ready' ||
    prepared.driver !== 'host-turn' ||
    prepared.purpose !== 'work-items' ||
    prepared.submitUrl !== base + '/host-turns' ||
    !prepared.submission?.id
  ) {
    report.result = 'turn-not-ready';
    return;
  }
  assert.equal(prepared.submission.purpose, 'work-items');
  assert.equal(prepared.submission.expectedDigest, context.digest);
  assert.equal(prepared.submission.session, sessionRecord.result.session);
  const policy = prepared.preview?.native;
  const sandbox = policy?.sandbox;
  report.policy = {
    sandbox: typeof sandbox === 'string' ? sandbox : sandbox?.type,
    directoryMatches: policy?.cwd === root,
  };
  if (
    !report.policy.directoryMatches ||
    !['readOnly', 'read-only'].includes(report.policy.sandbox)
  ) {
    report.result = 'read-only-policy-not-confirmed';
    return;
  }
  report.operationId = prepared.submission.id;
  const inspectPath = base + '/host-turns/' + prepared.submission.id;
  phase = 'submit-turn';
  report.requestCount.turnSubmissions++;
  const deadline = Date.now() + 180000;
  try {
    latest = await api(prepared.submitUrl, prepared.submission);
  } catch (error) {
    trace('turn-response-unavailable', { error: safeError(error) });
  }
  let lastState;
  let lastReconcileAt = 0;
  phase = 'inspect-turn';
  while (Date.now() < deadline) {
    latest = await api(inspectPath);
    rememberInspection(latest);
    if (latest.state !== lastState) {
      trace('turn', { state: latest.state, pending: latest.pending?.length ?? 0 });
      lastState = latest.state;
    }
    if (['completed', 'failed', 'interrupted', 'not-started'].includes(latest.state)) break;
    if (latest.pending?.length) {
      report.result = 'needs-user-decision';
      report.pendingMethods = latest.pending.map((item) => item.method);
      break;
    }
    if (
      latest.state === 'unknown' &&
      latest.canReconcile &&
      latest.turn &&
      Date.now() - lastReconcileAt > 5000
    ) {
      lastReconcileAt = Date.now();
      report.requestCount.reconciliations++;
      latest = await api(inspectPath + '/reconcile', {
        requestDigest: latest.requestDigest,
        turn: latest.turn,
      });
      rememberInspection(latest);
      trace('reconcile', { state: latest.state, recovery: latest.recoveryCheck?.state });
      if (['completed', 'failed', 'interrupted', 'not-started'].includes(latest.state)) break;
    }
    await pause(2000);
  }
  report.finalState = latest?.state ?? 'unknown';
  report.messages = (latest?.output?.messages ?? [])
    .map((item) => ({ phase: item.phase, text: item.text }))
    .slice(-8);
  report.fileChangeCount = latest?.output?.fileChanges?.length ?? 0;
  report.outputIncomplete = latest?.output?.incomplete ?? null;
  report.nativeItemTypes = [...new Set(nativeItems.values())].sort();
  report.nativeEventParseIssue = nativeEventParseIssue;
  report.terminalInvocationCount = [...nativeItems.values()].filter(
    (type) => type === 'commandExecution',
  ).length;
  const nonToolItems = new Set([
    'userMessage',
    'agentMessage',
    'reasoning',
    'plan',
    'contextCompaction',
  ]);
  const forbiddenTools = report.nativeItemTypes.filter((type) => !nonToolItems.has(type));
  report.transportAcceptance = latest?.state === 'completed' ? 'passed' : 'not-completed';
  report.constraintAcceptance = forbiddenTools.length
    ? 'failed'
    : nativeItems.size && !nativeEventParseIssue && report.outputIncomplete === false
      ? 'passed'
      : 'not-proven';
  if (report.result === 'not-started') {
    const answer =
      report.messages
        .filter((item) => item.phase === 'final_answer')
        .map((item) => item.text)
        .join('\n') || report.messages.map((item) => item.text).join('\n');
    if (/(?:已使用|使用了|已调用).{0,12}(?:终端|工具|命令)/.test(answer))
      report.constraintAcceptance = 'failed';
    let proposalAccepted = false;
    if (latest?.state === 'completed') {
      phase = 'inspect-original-proposal';
      try {
        const base = '/api/product/work/' + task;
        const candidates = await api(base + '/work-items/proposals');
        assert.equal(
          candidates.candidates.filter(
            (item) => item.operation === report.operationId && item.state === 'completed',
          ).length,
          1,
        );
        const result = await api(base + '/work-items/proposals/read', {
          operation: report.operationId,
        });
        assert.equal(result.origin.kind, 'native');
        assert.equal(result.origin.operation, report.operationId);
        assert.equal(result.current, true);
        assert.equal(result.proposal.basisDigest, prepared.submission.expectedDigest);
        assert.equal(result.proposal.taskId, task);
        assert.ok(result.proposal.summary.includes('月桥六号'));
        assert.equal(result.proposal.workItems.length, 1);
        assert.deepEqual(result.proposal.workItems[0].sources, ['main']);
        assert.deepEqual(result.proposal.workItems[0].dependsOn, []);
        assert.deepEqual(result.existing, []);
        const adoption = await api(base + '/work-items/adoption');
        assert.equal(adoption.reference, null);
        const detail = await api(base);
        assert.equal(detail.delivery, null);
        report.proposal = {
          operation: result.origin.operation,
          current: true,
          items: 1,
          adopted: false,
          deliveryStarted: false,
          summary: result.proposal.summary,
        };
        proposalAccepted = true;
      } catch (error) {
        report.proposalIssue = safeError(error);
      }
    }
    report.result =
      latest?.state === 'completed' && report.constraintAcceptance === 'failed'
        ? 'completed-with-constraint-violation'
        : latest?.state === 'completed' &&
            proposalAccepted &&
            answer.includes('月桥六号') &&
            !report.fileChangeCount &&
            report.constraintAcceptance === 'passed'
          ? 'passed'
          : latest?.state === 'completed'
            ? 'completed-output-needs-review'
            : ['failed', 'interrupted', 'not-started'].includes(latest?.state)
              ? latest.state
              : 'unknown-after-wait-budget';
  }
}
try {
  await run();
} catch (error) {
  report.result = 'observed-error';
  report.error = { phase, status: error.status ?? null, message: safeError(error) };
} finally {
  try {
    const after = await readFile(join(root, fileName), 'utf8');
    report.codeFile.afterSha256 = digest(after);
    report.codeFile.unchanged = after === material;
    if (!report.codeFile.unchanged) report.result = 'fixture-file-changed';
  } catch (error) {
    report.codeFile.readIssue = safeError(error);
  }
  if (protectedInputs) {
    try {
      report.protectedInputs.after = await inputDigests(Object.keys(protectedInputs));
      assert.deepEqual(report.protectedInputs.after, protectedInputs);
      report.protectedInputs.unchanged = true;
    } catch (error) {
      report.protectedInputs.issue = safeError(error);
      report.result = 'protected-inputs-unconfirmed';
    }
  }
  try {
    if (review) await review.stop();
    report.cleanup.reviewAndOwnedHostStopped = true;
  } catch (error) {
    report.cleanup.issue = safeError(error);
  }
  try {
    await rm(root, { recursive: true, force: true });
    report.cleanup.temporaryWorkspaceRemoved = true;
  } catch (error) {
    report.cleanup.workspaceIssue = safeError(error);
  }
  if (
    report.result === 'passed' &&
    (!report.cleanup.reviewAndOwnedHostStopped ||
      !report.cleanup.temporaryWorkspaceRemoved ||
      !report.protectedInputs?.unchanged ||
      !report.codeFile.unchanged)
  )
    report.result = 'cleanup-or-integrity-unconfirmed';
  report.finishedAt = new Date().toISOString();
  report.reportPath = join(artifacts, 'report.json');
  await writeFile(report.reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (report.result !== 'passed') process.exitCode = 1;
}
