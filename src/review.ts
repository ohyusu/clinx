import { productHtml, productPolicy, serveProductAsset } from './product-ui.js';
import { handleProductCatalogRequest } from './product-catalog-routes.js';
import { productPreviewPath, productWorkspaceRoute } from './product-workspace-routes.js';
import { productMaterialRoute } from './product-material-routes.js';
import {
  createProductTeamRuntime,
  closeProductTeamRuntime,
  handleProductTeamRequest,
} from './product-team-routes.js';
import {
  saveCandidate,
  readCandidate,
  listCandidates,
  previewCandidate,
} from './experience-candidates.js';
import {
  saveCandidateObservation,
  readCandidateObservation,
  listCandidateObservations,
  previewCandidateObservation,
} from './candidate-observations.js';
import { requirementInquiryAvailability } from './requirement-inquiry.js';
import { requirementProposalCandidates, readRequirementProposal } from './requirement-proposals.js';
import {
  previewRequirementAdoption,
  saveRequirementAdoption,
  readRequirementSubmission,
} from './requirement-adoptions.js';
import { workingChanges } from './working-changes.js';
import { inspectHostSessionCreation } from './host-session-create.js';
import { taskNativeSkillChoices } from './task-native-skills.js';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { delivery } from './delivery.js';
import { reviewSavedContext } from './review-saved-context.js';
import { reviewMaterials } from './review-materials.js';
import { renderDeliveryHtml } from './delivery-view.js';
import {
  addFeedback,
  addCodeReviewFeedback,
  updateFeedback,
  listFeedback,
  feedbackNotRecorded,
} from './feedback.js';
import { addResultFeedback, resultFeedbackNotRecorded } from './result-feedback.js';
import { previewCodeReview } from './code-review.js';
import { feedbackHandoff } from './feedback-handoff.js';
import { reviewHtml, reviewPolicy } from './review-ui.js';
import { workbenchShell } from './review-design.js';
import { reviewTeamHtml, reviewTeamPolicy } from './review-team-ui.js';
import { reviewTeamRequest } from './review-team.js';
import { taskBrowserHtml, taskBrowserPolicy } from './review-tasks.js';
import { taskRecoveryHtml, taskRecoveryPolicy } from './review-task-recovery-ui.js';
import { reviewTaskRecovery, saveTaskRecovery, TaskRecoveryNotRecorded } from './task-recovery.js';
import { listTasks, searchTasks, reviewTaskProgress, saveTaskProgress } from './task.js';
import {
  taskQueueStateSchema,
  reviewInterfaceReopenInputSchema,
  reviewInterfaceReopenResultSchema,
} from './schema.js';
import {
  reviewWorkItems,
  previewWorkItems,
  saveWorkItems,
  reviewWorkItemProgress,
  saveWorkItemProgress,
  inspectWorkItemProgress,
} from './work-items.js';
import {
  workItemProposalCandidates,
  readWorkItemProposal,
  previewWorkItemProposal,
  saveWorkItemProposal,
} from './work-item-proposals.js';
import { readWorkItemAdoption } from './work-item-adoptions.js';
import { prepareInvestigation, readInvestigationPreparation } from './investigations.js';
import { reviewInvestigation, saveInvestigationDecisions } from './investigation-decisions.js';
import { investigationHtml, investigationPolicy } from './review-investigation-ui.js';
import { comparisonHtml, comparisonPolicy } from './review-comparison-ui.js';
import {
  compareReceiptTests,
  compareReceiptDiagnostics,
  receiptIndex,
  inspectReceiptArtifacts,
  receiptArtifact,
} from './review-receipts.js';
import { reviewAgreement, saveReviewAgreement } from './review-agreement.js';
import { agreementHtml, agreementPolicy } from './review-agreement-ui.js';
import { previewReviewExecution } from './review-execution.js';
import { executionHtml, executionPolicy } from './review-execution-ui.js';
import { reviewResults } from './review-results.js';
import {
  prepareScenarioReview,
  listScenarioReviews,
  saveScenarioReview,
} from './scenario-review.js';
import { resultsHtml, resultsPolicy } from './review-results-ui.js';
import { reviewWorkspace, reviewWorkspaceEntry } from './review-workspace.js';
import { workspaceInputs } from './workspace-inputs.js';
import { workspaceHtml, workspacePolicy } from './review-workspace-ui.js';
import { sourcesHtml, sourcesPolicy } from './review-sources-ui.js';
import {
  previewSourceRegistration,
  saveSourceRegistration,
  SourceRegistrationNotRecorded,
  SourceLocationNotRecorded,
  sourceLocationCatalog,
  previewSourceLocation,
  saveSourceLocation,
} from './workspace-sources.js';
import {
  previewWorkspaceSetup,
  createWorkspaceConfiguration,
  workspaceConfiguration,
} from './workspace.js';
import {
  exportWorkspaceDefinition,
  previewWorkspaceDefinition,
  applyWorkspaceDefinition,
} from './workspace-definition.js';
import {
  workspaceDefinitionHtml,
  workspaceDefinitionPolicy,
} from './review-workspace-definition-ui.js';
import { inspectHostInputs } from './review-host-turns.js';
import {
  createReviewOwner,
  isReviewOwner,
  type ReviewOwner,
  type ReviewOptions,
} from './review-owner.js';
export type { ReviewOptions } from './review-owner.js';
import { hostConnectionHtml, hostConnectionPolicy } from './review-host-connection-ui.js';
import { hostTurnHtml, hostTurnPolicy } from './review-host-ui.js';
import { hostSessionScopes, listHostSessions } from './host-sessions.js';
import { taskHandoff } from './task-handoff.js';
import { prepareHostContinuation, inspectHostContinuation } from './host-continuation.js';
import { continuationHtml, continuationPolicy } from './review-continuation-ui.js';
import {
  reviewPlan,
  previewReviewPlan,
  saveReviewPlan,
  saveRecordedReviewPlan,
  readReviewPlanSave,
  sealReviewPlanSave,
} from './review-plan.js';
import { planHtml, planPolicy } from './review-plan-ui.js';
import {
  reviewCheckCatalog,
  reviewCheckReferences,
  previewCheckDefinition,
  saveCheckDefinition,
} from './workspace-checks.js';
import { checksHtml, checksPolicy } from './review-checks-ui.js';
import { reviewScenarios, previewScenarios, saveScenarios } from './review-scenarios.js';
import { scenariosHtml, scenariosPolicy } from './review-scenarios-ui.js';
import { reviewScenarioObservations } from './review-scenario-observations.js';
import {
  scenarioObservationsHtml,
  scenarioObservationsPolicy,
} from './review-scenario-observations-ui.js';
import { reviewAttachment, previewAttachment, saveAttachment } from './review-attachment.js';
import { attachmentHtml, attachmentPolicy } from './review-attachment-ui.js';
import {
  hostWorkIndex,
  withHostActivity,
  withInvestigationDelegation,
  withRequirementInquiry,
} from './host-work.js';
import { investigationSummary } from './investigation-summary.js';
import { reviewOverview } from './review-overview.js';
import { homeWorkSummary } from './review-home-state.js';
import { CliError, errorResult } from './output.js';
import { evidenceIndex } from './evidence-store.js';
import { inspectObservation, observationArtifact } from './review-observations.js';
import { executionObservations } from './review-execution-observations.js';
import { observationsHtml, observationsPolicy } from './review-observations-ui.js';

const MAX_BODY = 64 * 1024;
type ReopenedInterface = { id: string; url: string; taskId: string | null };
const interfaceRequests = new WeakMap<ReviewOwner, Map<string, Promise<ReopenedInterface>>>();

async function reopenInterface(
  owner: ReviewOwner,
  options: ReviewOptions,
  value: unknown,
): Promise<ReopenedInterface> {
  const input = reviewInterfaceReopenInputSchema.parse(value);
  let requests = interfaceRequests.get(owner);
  if (!requests) {
    requests = new Map();
    interfaceRequests.set(owner, requests);
  }
  const retained = requests.get(input.id);
  if (retained) return retained;
  if (requests.size >= 8)
    throw new CliError(
      'INTERFACE_OPEN_LIMIT',
      'Interface opening limit reached; use an existing workbench entry',
      'Continue using an existing workbench entry.',
    );
  // Store the promise before any asynchronous attachment can finish. Retrying a
  // lost response retrieves the same entry, never a replacement native session.
  const work = startReview(owner.root, owner.id, { ...options, port: 0 }, owner).then((session) =>
    reviewInterfaceReopenResultSchema.parse({
      id: input.id,
      url: session.url,
      taskId: session.taskId,
    }),
  );
  requests.set(input.id, work);
  return work;
}
async function body(request: IncomingMessage, limit = MAX_BODY): Promise<unknown> {
  if (request.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
    throw new Error('Send application/json');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error(`Request exceeds ${limit / 1024} KiB`);
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('Invalid request JSON');
  }
}

// Feedback writes are opt-in. A fixed task remains fixed; workspace task URLs each
// carry their own selection, never a mutable server-wide current task.
export async function startReview(
  root: string,
  id?: string,
  options: ReviewOptions = {},
  existingOwner?: ReviewOwner,
) {
  options = { ...options };
  const locale = options.locale ?? 'zh-CN';
  if (existingOwner !== undefined && !isReviewOwner(existingOwner))
    throw new Error('Use an existing operation owner created by this process');
  const port = options.port ?? 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Port must be 0–65535');
  const owner = existingOwner ?? (await createReviewOwner(root, id, options));
  let lease;
  try {
    lease = await owner.attach(root, id, options);
  } catch (error) {
    if (!existingOwner) {
      try {
        await owner.stop();
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Interface attachment and owner cleanup failed',
        );
      }
    }
    throw error;
  }
  // Every interface uses the same canonical workspace, exact task scope and
  // capabilities. Only presentation settings may differ between attachments.
  root = owner.root;
  const productTeams = createProductTeamRuntime(root, { locale });
  const { hostConnection, executions } = owner;
  async function deliverySummary(task: string) {
    let deliveryDelegation = null,
      deliveryDelegationIssue: string | null = null;
    try {
      deliveryDelegation = await owner.deliveries.summary(task);
    } catch (error) {
      deliveryDelegationIssue = String(error).slice(0, 4096);
    }
    return { deliveryDelegation, deliveryDelegationIssue };
  }
  async function taskHostWork(task: string) {
    const index = await hostWorkIndex(root, task);
    const delegated = withInvestigationDelegation(
      index,
      task,
      await owner.investigations.summary(task),
    );
    const projected = withRequirementInquiry(delegated, task, await owner.inquiries.summary(task));
    return {
      ...withHostActivity(projected, hostConnection.turns.activity(task)),
      feedbackRepairs: await owner.repairs.list(task),
      ...(await deliverySummary(task)),
    };
  }
  const selection = {
    ...(options.receipt === undefined ? {} : { receipt: options.receipt }),
    ...(options.claim === undefined ? {} : { claim: options.claim }),
  };
  const token = randomBytes(32).toString('hex');
  let origin = '';
  let active = 0;
  let activeSavedReads = 0;
  let stopping = false;
  const json = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(value));
  };
  const server = createServer(async (request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('content-security-policy', reviewPolicy);
    response.setHeader('x-frame-options', 'DENY');
    if (request.headers.host !== origin.slice('http://'.length)) {
      json(response, 421, { error: 'Unexpected Host' });
      return;
    }
    let pathname = request.url ?? '';
    const taskRoute =
      id === undefined ? /^\/tasks\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})(\/.*)$/.exec(pathname) : null;
    const selectedId = id ?? taskRoute?.[1];
    if (taskRoute) pathname = taskRoute[2]!;
    const page = (html: string) =>
      workbenchShell(html, {
        locale: locale,
        base: taskRoute ? `/tasks/${taskRoute[1]}` : '',
        section: pathname,
        workspace: id === undefined,
        nativeTurns: hostConnection.enabled,
        taskWrites: options.allowTaskWrites === true,
      });
    const target = URL.parse(pathname, origin);
    if (
      !target ||
      target.origin !== origin ||
      !pathname.startsWith('/') ||
      pathname.startsWith('//')
    ) {
      json(response, 400, { error: 'Invalid review request path' });
      return;
    }
    const productPath = target.pathname;
    if (request.method === 'GET' && !taskRoute && (await serveProductAsset(response, productPath)))
      return;
    if (
      request.method === 'GET' &&
      selectedId === undefined &&
      (productPath === '/' || /^\/app(?:\/|$)/.test(productPath))
    ) {
      response.setHeader('content-security-policy', productPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(productHtml(locale));
      return;
    }
    if (pathname === '/legacy' && selectedId === undefined) pathname = '/';
    if (pathname === '/recovery' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', taskRecoveryPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(taskRecoveryHtml(locale)));
      return;
    }
    if (
      request.method === 'GET' &&
      ((pathname === '/new' && id === undefined && !taskRoute) ||
        (pathname === '/agreement' && selectedId !== undefined))
    ) {
      response.setHeader('content-security-policy', agreementPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(agreementHtml(locale)));
      return;
    }
    if (pathname === '/attachment' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', attachmentPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(attachmentHtml(locale)));
      return;
    }
    if (pathname === '/investigation' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', investigationPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(investigationHtml(locale)));
      return;
    }
    if (pathname === '/observations' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', observationsPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(observationsHtml(locale)));
      return;
    }
    if (
      pathname === '/scenario-observations' &&
      selectedId !== undefined &&
      request.method === 'GET'
    ) {
      response.setHeader('content-security-policy', scenarioObservationsPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(scenarioObservationsHtml(locale)));
      return;
    }
    if (pathname === '/scenarios' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', scenariosPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(scenariosHtml(locale)));
      return;
    }
    if (pathname === '/plan' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', planPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(planHtml(locale)));
      return;
    }
    if (
      (pathname === '/agent' || pathname === '/work') &&
      selectedId !== undefined &&
      request.method === 'GET'
    ) {
      response.setHeader('content-security-policy', hostTurnPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(hostTurnHtml(locale)));
      return;
    }
    if (pathname === '/continuation' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', continuationPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(continuationHtml(locale)));
      return;
    }
    if (
      ['/comparison', '/diagnostic-comparison'].includes(pathname) &&
      selectedId !== undefined &&
      request.method === 'GET'
    ) {
      response.setHeader('content-security-policy', comparisonPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(comparisonHtml(locale, pathname === '/diagnostic-comparison')));
      return;
    }
    if (pathname === '/results' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', resultsPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(resultsHtml({ locale: locale })));
      return;
    }
    if (pathname === '/execution' && selectedId !== undefined && request.method === 'GET') {
      response.setHeader('content-security-policy', executionPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(executionHtml(locale)));
      return;
    }
    if (pathname === '/checks' && id === undefined && !taskRoute && request.method === 'GET') {
      response.setHeader('content-security-policy', checksPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(checksHtml(locale)));
      return;
    }
    if (pathname === '/sources' && id === undefined && !taskRoute && request.method === 'GET') {
      response.setHeader('content-security-policy', sourcesPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(sourcesHtml(locale)));
      return;
    }
    if (
      pathname === '/workspace-definition' &&
      id === undefined &&
      !taskRoute &&
      request.method === 'GET'
    ) {
      response.setHeader('content-security-policy', workspaceDefinitionPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(workspaceDefinitionHtml(locale)));
      return;
    }
    if (pathname === '/workspace' && id === undefined && !taskRoute && request.method === 'GET') {
      response.setHeader('content-security-policy', workspacePolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(workspaceHtml(locale)));
      return;
    }
    if (pathname === '/team' && request.method === 'GET') {
      response.setHeader('content-security-policy', reviewTeamPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(reviewTeamHtml(locale)));
      return;
    }
    if (pathname === '/connections' && request.method === 'GET') {
      response.setHeader('content-security-policy', hostConnectionPolicy);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(page(hostConnectionHtml(locale)));
      return;
    }
    if (pathname === '/' && request.method === 'GET') {
      // The unauthenticated shell contains no workspace, task or token data.
      if (selectedId === undefined) {
        response.setHeader('content-security-policy', taskBrowserPolicy);
      }
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        page(
          selectedId === undefined
            ? taskBrowserHtml(
                locale,
                options.allowFeedback ?? false,
                options.allowTaskWrites ?? false,
                options.allowChecks ?? false,
                {
                  allowHostTurns: hostConnection.enabled,
                  allowAttachments: options.allowAttachments ?? false,
                  allowCheckWrites: options.allowCheckWrites ?? false,
                  allowWorkspaceSetup: options.allowWorkspaceSetup ?? false,
                  allowSourceRegistration: options.allowSourceRegistration ?? false,
                  allowSourceRelocation: options.allowSourceRelocation ?? false,
                },
              )
            : reviewHtml(locale),
        ),
      );
      return;
    }
    const supplied = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
    // A delivered HTML result is framed by the product page, and a frame
    // navigation cannot attach the Bearer header. That one route authenticates
    // with its own unguessable HMAC token instead; every other route still
    // requires the session credential.
    const framedPreview =
      request.method === 'GET' &&
      selectedId === undefined &&
      pathname.split('?')[0] === productPath &&
      productPreviewPath.test(productPath);
    if (!framedPreview) {
      if (
        !/^[a-f0-9]{64}$/.test(supplied) ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(token))
      ) {
        json(response, 401, { error: 'Review access token required' });
        return;
      }
    }
    if (request.headers.origin !== undefined && request.headers.origin !== origin) {
      json(response, 403, { error: 'Unexpected Origin' });
      return;
    }
    // This probe proves only the existing Bearer credential. It does not read
    // workspace state, open a native connection, or occupy a work inspection slot.
    if (pathname === '/api/access' && request.method === 'GET') {
      json(response, 200, { connected: true });
      return;
    }
    // The route owns this identity even when project inspection fails. Keep it
    // behind authentication and out of the public shell and inspection queue.
    // It locates a task; it does not assert that its files exist or are readable.
    if (pathname === '/api/task-identity' && request.method === 'GET') {
      if (selectedId === undefined)
        json(response, 400, { error: 'Select a task before reading its identity' });
      else json(response, 200, { kind: 'clinx-task-identity', taskId: selectedId });
      return;
    }
    const writing = request.method === 'POST' || request.method === 'PATCH';
    const productRequest = selectedId === undefined && /^\/api\/product(?:\/|\?|$)/.test(pathname);
    if (productRequest && writing && request.headers.origin !== origin) {
      json(response, 403, {
        error: 'Product writes require the current request origin',
        notRecorded: true,
      });
      return;
    }

    const teamWriting = writing && /^\/api\/team(?:\/|\?|$)/.test(pathname);
    if (teamWriting && (!options.allowTeamWrites || request.headers.origin !== origin)) {
      json(response, 403, {
        error: 'Team collaboration writes are disabled or the request origin is missing',
        notRecorded: true,
      });
      return;
    }
    const interfaceReopening = pathname === '/api/interface/reopen' && request.method === 'POST';
    const hostConnecting = pathname === '/api/host-connection' && request.method === 'POST';
    const hostLocalStarting =
      pathname === '/api/host-connection/local' && request.method === 'POST';
    const hostCreating =
      selectedId !== undefined &&
      pathname === '/api/host-session-creations' &&
      request.method === 'POST';
    const hostTurning =
      selectedId !== undefined &&
      request.method === 'POST' &&
      /^\/api\/host-turns(?:\/.*)?$/.test(pathname);
    const inquiryWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      /^\/api\/requirement-inquiries(?:\/.*)?$/.test(pathname);
    const deliveryWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      /^\/api\/deliveries(?:\/.*)?$/.test(pathname);
    const deliveryAnswerWriting =
      deliveryWriting && /^\/api\/deliveries\/[a-f0-9-]{36}\/decisions$/.test(pathname);
    const deliveryObserving =
      deliveryWriting && /^\/api\/deliveries\/[a-f0-9-]{36}\/observe$/.test(pathname);
    const repairWriting =
      selectedId !== undefined && request.method === 'POST' && pathname === '/api/feedback-repairs';
    const repairCancelling =
      selectedId !== undefined &&
      request.method === 'POST' &&
      /^\/api\/feedback-repairs\/[a-f0-9-]{36}\/cancel$/.test(pathname);
    const delegationWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      /^\/api\/investigation-delegations(?:\/.*)?$/.test(pathname);
    const hostReading =
      selectedId !== undefined && pathname === '/api/host-sessions' && request.method === 'POST';
    const attachmentWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      [
        '/api/attachment',
        '/api/attachment/preview',
        '/api/candidates',
        '/api/candidates/preview',
        '/api/candidate-observations',
        '/api/candidate-observations/preview',
      ].includes(pathname);
    const scenarioWriting =
      selectedId !== undefined &&
      ((pathname === '/api/scenarios' && request.method === 'PATCH') ||
        (pathname === '/api/scenarios/preview' && request.method === 'POST'));
    const planWriting =
      selectedId !== undefined &&
      ((pathname === '/api/plan' && request.method === 'PATCH') ||
        (['/api/plan/preview', '/api/plan/saves', '/api/plan/saves/seal'].includes(pathname) &&
          request.method === 'POST'));
    const workItemWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      /^\/api\/work-items(?:[/?]|$)/.test(pathname);
    const workItemProposalReading =
      selectedId !== undefined &&
      request.method === 'POST' &&
      new URL(pathname, origin).pathname === '/api/work-items/proposals/read';
    const requirementProposalReading =
      selectedId !== undefined &&
      request.method === 'POST' &&
      ['/api/agreement/proposals/read', '/api/agreement/proposals/preview'].includes(pathname);
    const requirementProposalWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      pathname === '/api/agreement/proposals/save';
    const investigationWriting =
      selectedId !== undefined &&
      request.method === 'POST' &&
      (pathname === '/api/investigations/inputs' ||
        /^\/api\/investigations\/[a-f0-9-]+\/decisions$/.test(pathname));
    const taskWriting =
      (selectedId !== undefined && pathname === '/api/recovery' && request.method === 'POST') ||
      (selectedId !== undefined &&
        ['/api/progress', '/api/scenario-reviews'].includes(pathname) &&
        request.method === 'POST') ||
      scenarioWriting ||
      planWriting ||
      workItemWriting ||
      requirementProposalWriting ||
      investigationWriting ||
      (pathname === '/api/agreement' && request.method === 'PATCH' && selectedId !== undefined) ||
      (pathname === '/api/tasks' && request.method === 'POST' && id === undefined && !taskRoute);
    const checkWriting =
      id === undefined &&
      !taskRoute &&
      ((pathname === '/api/check-catalog' && request.method === 'PATCH') ||
        (pathname === '/api/check-catalog/preview' && request.method === 'POST'));
    const sourceRegistering =
      id === undefined &&
      !taskRoute &&
      request.method === 'POST' &&
      [
        '/api/source-registrations',
        '/api/source-registrations/preview',
        '/api/source-registrations/inputs',
      ].includes(pathname);
    const sourceWriting =
      id === undefined &&
      !taskRoute &&
      ((pathname === '/api/source-locations' && request.method === 'PATCH') ||
        (pathname === '/api/source-locations/preview' && request.method === 'POST'));
    const workspaceDefinitionWriting =
      id === undefined &&
      !taskRoute &&
      request.method === 'POST' &&
      ['/api/workspace-definition', '/api/workspace-definition/preview'].includes(pathname);
    const workspaceWriting =
      id === undefined &&
      !taskRoute &&
      request.method === 'POST' &&
      ['/api/workspace', '/api/workspace/preview', '/api/workspace/inputs'].includes(pathname);
    const executionWriting =
      selectedId !== undefined &&
      (pathname === '/api/executions' || /^\/api\/executions\/[^/]+\/cancel$/.test(pathname));
    // An authenticated same-origin submission refused before admission may
    // recover its draft only when absence is proven in a bounded owner lane.
    // Cross-origin/auth failures and stopping/busy owners retain no such claim.
    const unrecordedRefusal = async () => {
      if (
        selectedId === undefined ||
        request.method !== 'POST' ||
        request.headers.origin !== origin ||
        stopping ||
        owner.state !== 'running' ||
        !['/api/feedback-repairs', '/api/result-feedback'].includes(pathname)
      )
        return {};
      const release = lease.admit(true);
      if (!release) return {};
      try {
        const input = await body(request);
        const absent =
          pathname === '/api/feedback-repairs'
            ? await owner.repairs.notRecorded(selectedId, input)
            : await resultFeedbackNotRecorded(root, selectedId, input);
        return absent && !stopping && owner.state === 'running'
          ? { notRecorded: true, taskId: selectedId, input }
          : {};
      } catch {
        return {};
      } finally {
        release();
      }
    };
    if (
      writing &&
      !teamWriting &&
      !productRequest &&
      (!(interfaceReopening ||
      workItemProposalReading ||
      requirementProposalReading ||
      repairCancelling
        ? true
        : hostLocalStarting
          ? options.allowLocalHostStart
          : hostConnecting
            ? options.allowHostSetup || hostConnection.enabled
            : hostCreating
              ? hostConnection.allowCreate
              : repairWriting
                ? options.allowFeedback && hostConnection.enabled
                : deliveryWriting
                  ? deliveryObserving
                    ? hostConnection.enabled
                    : options.allowTaskWrites && (deliveryAnswerWriting || hostConnection.enabled)
                  : hostTurning || delegationWriting || inquiryWriting
                    ? hostConnection.enabled
                    : hostReading
                      ? options.allowHostRead
                      : attachmentWriting
                        ? options.allowAttachments
                        : workspaceDefinitionWriting
                          ? options.allowWorkspaceSetup && options.allowCheckWrites
                          : checkWriting
                            ? options.allowCheckWrites
                            : sourceRegistering
                              ? options.allowSourceRegistration
                              : sourceWriting
                                ? options.allowSourceRelocation
                                : workspaceWriting
                                  ? options.allowWorkspaceSetup
                                  : executionWriting
                                    ? options.allowChecks
                                    : taskWriting
                                      ? options.allowTaskWrites
                                      : options.allowFeedback) ||
        request.headers.origin !== origin)
    ) {
      json(response, 403, {
        ...(await unrecordedRefusal()),
        error: hostLocalStarting
          ? 'Local AI connection startup is disabled or the request origin is missing'
          : hostConnecting
            ? 'AI connection setup is disabled or the request origin is missing'
            : repairWriting
              ? 'Feedback repair requires feedback writes, an enabled AI connection and the request origin'
              : deliveryWriting
                ? 'Delivery requires task writes, an enabled native connection and the request origin'
                : inquiryWriting
                  ? 'Requirement inquiry is disabled or the request origin is missing'
                  : delegationWriting
                    ? 'Automatic investigation is disabled or the request origin is missing'
                    : hostTurning
                      ? 'Native browser turns are disabled or the request origin is missing'
                      : hostReading
                        ? 'Native session reads are disabled or the request origin is missing'
                        : attachmentWriting
                          ? 'Observation attachment writes are disabled or the request origin is missing'
                          : workspaceDefinitionWriting
                            ? 'Reusable project setup requires workspace and check definition writes and the request origin'
                            : checkWriting
                              ? 'Check definition writes are disabled or the request origin is missing'
                              : sourceRegistering
                                ? 'Source registration is disabled or the request origin is missing'
                                : sourceWriting
                                  ? 'Source relocation is disabled or the request origin is missing'
                                  : workspaceWriting
                                    ? 'Workspace setup is disabled or the request origin is missing'
                                    : executionWriting
                                      ? 'Project checks are disabled or the request origin is missing'
                                      : taskWriting
                                        ? 'Task writes are disabled or the request origin is missing'
                                        : 'Feedback writes are disabled or the request origin is missing',
      });
      return;
    }
    // A small saved-record read must not compete with the two existing work
    // inspection slots. The overview starts all three reads independently;
    // without this bounded lane a normal first visit rejects its own request.
    const savedReading =
      request.method === 'GET' &&
      selectedId !== undefined &&
      /^\/api\/saved-context(?:\?.*)?$/.test(pathname);
    // The product shell and page read the same durable catalog concurrently.
    // Keep this bounded read lane independent from work inspection and writes.
    const productReading =
      request.method === 'GET' &&
      productRequest &&
      /^\/api\/product\/(?:catalog|projects|resources|requests|session|teams|work)(?:\/|\?|$)/.test(
        pathname,
      );
    // A task page renders plan, scenarios and work items together. Those are
    // pure reads of saved declarations; if they share the two work-inspection
    // slots the page starves itself and shows a busy error on first load.
    const planReading =
      request.method === 'GET' &&
      selectedId !== undefined &&
      /^\/api\/(?:plan|scenarios|work-items|agreement)(?:\?.*)?$/.test(pathname);
    const releaseRequest = stopping
      ? null
      : lease.admit(savedReading, productReading || planReading);
    if (!releaseRequest) {
      json(response, 503, {
        error: 'Review is busy; retry after the current request',
        // This exact HTTP attempt was refused before cancellation entered the
        // owner. The caller may explicitly try again; a missing response still
        // proves nothing. Do not read an unadmitted request body to echo it.
        ...(repairCancelling
          ? { cancelNotRecorded: true, taskId: selectedId, id: pathname.split('/')[3]! }
          : {}),
        ...(await unrecordedRefusal()),
      });
      return;
    }
    if (savedReading) activeSavedReads++;
    else active++;
    try {
      if (productRequest) {
        const url = target;
        if (url.pathname === '/api/product/session' && request.method === 'GET') {
          json(response, 200, {
            workspaceId: createHash('sha256').update(root).digest('hex'),
            capabilities: {
              manageWorkspace: options.allowWorkspaceSetup === true,
              manageTeam: options.allowTeamWrites === true,
            },
          });
          return;
        }
        const resourceWrite = /^\/api\/product\/resources(?:\/[a-f0-9-]{36})?$/i.test(url.pathname);
        const input = writing
          ? await body(request, resourceWrite ? 256 * 1024 : MAX_BODY)
          : undefined;
        const teamProductReply = await handleProductTeamRequest({
          runtime: productTeams,
          method: request.method ?? '',
          pathname: url.pathname,
          ...(input === undefined ? {} : { body: input }),
          allowWrites: options.allowTeamWrites === true,
        });
        if (teamProductReply) {
          json(response, teamProductReply.status, teamProductReply.body);
          return;
        }
        const catalogReply = await handleProductCatalogRequest({
          root,
          method: request.method ?? '',
          pathname: url.pathname,
          searchParams: url.searchParams,
          ...(input === undefined ? {} : { body: input }),
          allowWrites: options.allowWorkspaceSetup === true,
        });
        if (catalogReply) {
          json(response, catalogReply.status, catalogReply.body);
          return;
        }
        const materialReply = await productMaterialRoute(
          {
            root,
            method: request.method ?? '',
            pathname: url.pathname,
            searchParams: url.searchParams,
            ...(input === undefined ? {} : { body: input }),
          },
          options,
          () => (hostConnection.enabled ? (hostConnection.turns.endpoint ?? undefined) : undefined),
        );
        if (materialReply) {
          json(response, materialReply.status, materialReply.body);
          return;
        }
        const productReply = await productWorkspaceRoute(
          {
            root,
            method: request.method ?? '',
            pathname: url.pathname,
            searchParams: url.searchParams,
            ...(input === undefined ? {} : { body: input }),
          },
          { options, owner, previewSecret: token },
        );
        if (!productReply) json(response, 404, { error: 'Unknown product endpoint' });
        else if (productReply.binary) {
          // Route-specific headers must win over the server-wide defaults
          // (for example a same-origin HTML result preview that is framed).
          for (const [name, value] of Object.entries(productReply.headers ?? {}))
            response.setHeader(name, value);
          response.writeHead(productReply.status);
          response.end(productReply.binary);
        } else json(response, productReply.status, productReply.body);
        return;
      }
      const teamResponse = await reviewTeamRequest({
        root,
        ...(selectedId === undefined ? {} : { taskId: selectedId }),
        pathname,
        method: request.method ?? '',
        options,
        readBody: () => body(request),
      });
      if (teamResponse) {
        json(response, teamResponse.status, teamResponse.body);
      } else if (interfaceReopening) {
        json(response, 200, await reopenInterface(owner, options, await body(request)));
      } else if (selectedId !== undefined && /^\/api\/feedback-repairs(?:\/.*)?$/.test(pathname)) {
        if (pathname === '/api/feedback-repairs' && request.method === 'POST') {
          const input = await body(request);
          try {
            json(response, 202, await owner.repairs.start(selectedId, input));
          } catch (error) {
            const detail = errorResult(error, 'review');
            json(response, /already exists|already owns|[Ll]ock/.test(detail.error) ? 409 : 400, {
              ...detail,
              ...((await owner.repairs.notRecorded(selectedId, input))
                ? { notRecorded: true, taskId: selectedId, input }
                : {}),
            });
          }
        } else if (pathname === '/api/feedback-repairs' && request.method === 'GET') {
          json(response, 200, await owner.repairs.list(selectedId));
        } else if (repairCancelling) {
          const value = await body(request);
          if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            Object.keys(value).length !== 1 ||
            !('requestDigest' in value) ||
            typeof value.requestDigest !== 'string' ||
            !/^[a-f0-9]{64}$/.test(value.requestDigest)
          )
            throw new Error('Repair cancellation requires the exact request digest');
          // Stopping this owner's exact work stays available when a start
          // capability is withdrawn. Authentication and same Origin still apply.
          json(
            response,
            200,
            await owner.repairs.cancel(selectedId, pathname.split('/')[3]!, value.requestDigest),
          );
        } else if (pathname === '/api/feedback-repairs/availability' && request.method === 'POST') {
          const value = await body(request);
          if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            Object.keys(value).length !== 1 ||
            !('input' in value)
          )
            throw new Error('Repair availability requires one input object');
          json(response, 200, await owner.repairs.availability(selectedId, value.input));
        } else if (
          /^\/api\/feedback-repairs\/[a-f0-9-]{36}$/.test(pathname) &&
          request.method === 'GET'
        )
          json(response, 200, await owner.repairs.inspect(selectedId, pathname.split('/')[3]!));
        else json(response, 405, { error: 'Method not allowed' });
      } else if (selectedId !== undefined && /^\/api\/deliveries(?:\/.*)?$/.test(pathname)) {
        const decisionURL = new URL(pathname, origin),
          decisionRoute = /^\/api\/deliveries\/([a-f0-9-]{36})\/decisions$/.exec(
            decisionURL.pathname,
          );
        if (decisionRoute) {
          if (request.method === 'GET') {
            const keys = [...decisionURL.searchParams.keys()];
            if (
              keys.some((key) => key !== 'submission') ||
              decisionURL.searchParams.getAll('submission').length > 1
            )
              throw new Error('Select at most one exact decision submission');
            json(
              response,
              200,
              await owner.deliveries.decisions(
                selectedId,
                decisionRoute[1]!,
                decisionURL.searchParams.get('submission') ?? undefined,
              ),
            );
          } else if (request.method === 'POST' && !decisionURL.search)
            json(
              response,
              200,
              await owner.deliveries.answerDecisions(
                selectedId,
                decisionRoute[1]!,
                await body(request),
              ),
            );
          else json(response, 405, { error: 'Unsupported decision method or selectors' });
        } else if (pathname === '/api/deliveries/preview' && request.method === 'POST')
          json(response, 200, await owner.deliveries.prepare(selectedId, await body(request)));
        else if (pathname === '/api/deliveries' && request.method === 'POST')
          json(response, 202, await owner.deliveries.start(selectedId, await body(request)));
        else if (pathname === '/api/deliveries/current' && request.method === 'GET')
          json(response, 200, { delivery: await owner.deliveries.summary(selectedId) });
        else if (/^\/api\/deliveries\/[a-f0-9-]{36}$/.test(pathname) && request.method === 'GET')
          json(response, 200, await owner.deliveries.inspect(selectedId, pathname.split('/')[3]!));
        else if (
          /^\/api\/deliveries\/[a-f0-9-]{36}\/observe$/.test(pathname) &&
          request.method === 'POST'
        ) {
          const input = await body(request);
          if (
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            Object.keys(input).length
          )
            throw new Error('Observing a native delivery requires an empty object');
          json(response, 200, await owner.deliveries.observe(selectedId, pathname.split('/')[3]!));
        } else if (
          /^\/api\/deliveries\/[a-f0-9-]{36}\/reply$/.test(pathname) &&
          request.method === 'POST'
        )
          json(
            response,
            200,
            await owner.deliveries.reply(selectedId, pathname.split('/')[3]!, await body(request)),
          );
        else if (
          /^\/api\/deliveries\/[a-f0-9-]{36}\/cancel$/.test(pathname) &&
          request.method === 'POST'
        )
          json(
            response,
            200,
            await owner.deliveries.cancel(selectedId, pathname.split('/')[3]!, await body(request)),
          );
        else if (
          /^\/api\/deliveries\/[a-f0-9-]{36}\/steer$/.test(pathname) &&
          request.method === 'POST'
        )
          json(
            response,
            200,
            await owner.deliveries.steer(selectedId, pathname.split('/')[3]!, await body(request)),
          );
        else if (
          /^\/api\/deliveries\/[a-f0-9-]{36}\/steer\/[a-f0-9-]{36}$/.test(pathname) &&
          request.method === 'GET'
        )
          json(
            response,
            200,
            await owner.deliveries.inspectSteer(
              selectedId,
              pathname.split('/')[3]!,
              pathname.split('/')[5]!,
            ),
          );
        else json(response, 405, { error: 'Unknown delivery endpoint or method' });
      } else if (
        selectedId !== undefined &&
        /^\/api\/requirement-inquiries(?:[/?]|$)/.test(pathname)
      ) {
        if (pathname === '/api/requirement-inquiries' && request.method === 'POST')
          json(response, 202, await owner.inquiries.start(selectedId, await body(request)));
        else if (
          /^\/api\/requirement-inquiries\/[a-f0-9-]{36}$/.test(pathname) &&
          request.method === 'GET'
        )
          json(response, 200, await owner.inquiries.inspect(selectedId, pathname.split('/')[3]!));
        else if (
          /^\/api\/requirement-inquiries\/[a-f0-9-]{36}\/stop$/.test(pathname) &&
          request.method === 'POST'
        ) {
          const input = await body(request);
          if (
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            Object.keys(input).length
          )
            throw new Error('Stopping an inquiry requires an empty object');
          json(response, 200, await owner.inquiries.stopTask(selectedId, pathname.split('/')[3]!));
        } else json(response, 405, { error: 'Method not allowed' });
      } else if (
        selectedId !== undefined &&
        /^\/api\/investigation-delegations(?:[/?]|$)/.test(pathname)
      ) {
        const location = new URL(pathname, origin),
          route = location.pathname;
        if (route === '/api/investigation-delegations' && request.method === 'GET') {
          if (
            [...location.searchParams.keys()].some(
              (key) => !['operation', 'reportDigest'].includes(key),
            ) ||
            ['operation', 'reportDigest'].some(
              (key) => location.searchParams.getAll(key).length !== 1,
            )
          )
            throw new Error('Select one exact investigation report');
          json(
            response,
            200,
            await owner.investigations.availability(
              selectedId,
              location.searchParams.get('operation')!,
              location.searchParams.get('reportDigest')!,
            ),
          );
        } else if (
          route === '/api/investigation-delegations' &&
          request.method === 'POST' &&
          !location.search
        ) {
          json(response, 202, await owner.investigations.start(selectedId, await body(request)));
        } else {
          const match = /^\/api\/investigation-delegations\/([a-f0-9-]{36})(\/stop)?$/.exec(route);
          if (!match || location.search)
            throw new Error('Invalid investigation delegation request');
          if (!match[2] && request.method === 'GET')
            json(response, 200, await owner.investigations.inspect(selectedId, match[1]!));
          else if (match[2] && request.method === 'POST') {
            const input = await body(request);
            if (
              !input ||
              typeof input !== 'object' ||
              Array.isArray(input) ||
              Object.keys(input).length
            )
              throw new Error('Stopping accepts an empty object');
            json(response, 200, await owner.investigations.stopTask(selectedId, match[1]!));
          } else json(response, 405, { error: 'Method not allowed' });
        }
      } else if (selectedId !== undefined && /^\/api\/investigations(?:[/?]|$)/.test(pathname)) {
        const location = new URL(pathname, origin);
        if (location.search) throw new Error('Investigation requests do not accept URL selectors');
        const inputRead = /^\/api\/investigations\/inputs\/([a-f0-9-]+)$/.exec(pathname);
        const reportRead = /^\/api\/investigations\/([a-f0-9-]+)$/.exec(pathname);
        const decisions = /^\/api\/investigations\/([a-f0-9-]+)\/decisions$/.exec(pathname);
        if (pathname === '/api/investigations/inputs' && request.method === 'POST') {
          json(
            response,
            200,
            await prepareInvestigation(root, selectedId, await body(request, 384 * 1024)),
          );
        } else if (inputRead && request.method === 'GET') {
          json(response, 200, await readInvestigationPreparation(root, selectedId, inputRead[1]!));
        } else if (reportRead && request.method === 'GET') {
          const report = await reviewInvestigation(root, selectedId, reportRead[1]!);
          json(response, 200, {
            ...report,
            decisionIntentStatus: await owner.investigations.decisionIntentStatus(
              selectedId,
              report.decisionIntent,
            ),
            inheritedDecisions: await owner.investigations.effectiveDecisions(
              selectedId,
              reportRead[1]!,
              report.reportDigest,
            ),
            delegationEnabled: hostConnection.enabled,
            allowTaskWrites: options.allowTaskWrites ?? false,
          });
        } else if (decisions && request.method === 'POST') {
          const value = await body(request);
          json(
            response,
            200,
            await owner.investigations.withDecisionSave(
              selectedId,
              decisions[1]!,
              value,
              (target) =>
                saveInvestigationDecisions(root, selectedId, decisions[1]!, value, target),
            ),
          );
        } else throw new Error('Unsupported investigation endpoint or method');
      } else if (pathname === '/api/host-connection' && request.method === 'GET') {
        json(response, 200, hostConnection.status());
      } else if (pathname === '/api/host-connection/local' && request.method === 'POST') {
        json(response, 200, await hostConnection.startLocal(await body(request)));
      } else if (pathname === '/api/host-connection' && request.method === 'POST') {
        json(response, 200, await hostConnection.connect(await body(request)));
      } else if (selectedId !== undefined && /^\/api\/work-items(?:[/?]|$)/.test(pathname)) {
        if (pathname.length > 2048) throw new Error('Work item selection is too long');
        const location = new URL(pathname, origin),
          path = location.pathname,
          query = location.searchParams;
        const progress = [
          '/api/work-items/progress',
          '/api/work-items/progress/save',
          '/api/work-items/progress/submission',
        ].includes(path);
        const submission = path === '/api/work-items/progress/submission';
        for (const key of query.keys())
          if (
            !(submission ? ['item', 'id'] : progress ? ['item'] : []).includes(key) ||
            query.getAll(key).length !== 1
          )
            throw new Error('Use only the declared work item selectors once');
        const item = query.get('item');
        if (progress && (!item || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(item)))
          throw new Error('Select a declared work item');
        if (path === '/api/work-items/proposals' && request.method === 'GET') {
          json(response, 200, {
            ...(await workItemProposalCandidates(root, selectedId)),
            allowTaskWrites: options.allowTaskWrites ?? false,
          });
        } else if (path === '/api/work-items/proposals/adoption' && request.method === 'GET') {
          json(response, 200, await readWorkItemAdoption(root, selectedId));
        } else if (path === '/api/work-items/proposals/read' && request.method === 'POST') {
          json(
            response,
            200,
            await readWorkItemProposal(root, selectedId, await body(request, 1024 * 1024)),
          );
        } else if (path === '/api/work-items/proposals/preview' && request.method === 'POST') {
          json(
            response,
            200,
            await previewWorkItemProposal(root, selectedId, await body(request, 1024 * 1024)),
          );
        } else if (path === '/api/work-items/proposals/save' && request.method === 'POST') {
          json(
            response,
            200,
            await saveWorkItemProposal(root, selectedId, await body(request, 1024 * 1024)),
          );
        } else if (path === '/api/work-items' && request.method === 'GET') {
          json(response, 200, {
            ...(await reviewWorkItems(root, selectedId)),
            allowTaskWrites: options.allowTaskWrites ?? false,
            hostWork: await taskHostWork(selectedId),
          });
        } else if (path === '/api/work-items/preview' && request.method === 'POST') {
          json(response, 200, await previewWorkItems(root, selectedId, await body(request)));
        } else if (path === '/api/work-items/save' && request.method === 'POST') {
          json(response, 200, await saveWorkItems(root, selectedId, await body(request)));
        } else if (path === '/api/work-items/progress' && request.method === 'GET') {
          json(response, 200, {
            ...(await reviewWorkItemProgress(root, selectedId, item!)),
            allowTaskWrites: options.allowTaskWrites ?? false,
          });
        } else if (path === '/api/work-items/progress/save' && request.method === 'POST') {
          json(
            response,
            200,
            await saveWorkItemProgress(root, selectedId, item!, await body(request)),
          );
        } else if (submission && request.method === 'GET') {
          const saved = await inspectWorkItemProgress(
            root,
            selectedId,
            item!,
            query.get('id') ?? '',
          );
          json(
            response,
            saved ? 200 : 404,
            saved ?? { error: 'Submission is not visible; do not infer that it was never saved' },
          );
        } else json(response, 405, { error: 'Unknown work item endpoint or method' });
      } else if (
        selectedId !== undefined &&
        request.method === 'POST' &&
        pathname === '/api/scenario-reviews'
      ) {
        json(response, 200, await saveScenarioReview(root, selectedId, await body(request)));
      } else if (
        selectedId !== undefined &&
        request.method === 'GET' &&
        /^\/api\/scenario-reviews(?:[/?]|$)/.test(pathname)
      ) {
        if (pathname.length > 8192) throw new Error('Scenario review selection is too long');
        const location = new URL(pathname, origin),
          path = location.pathname;
        const preparing = path === '/api/scenario-reviews/prepare';
        for (const key of location.searchParams.keys())
          if (
            !(preparing ? ['scenario', 'receipt', 'claim', 'sha256'] : ['scenario']).includes(
              key,
            ) ||
            location.searchParams.getAll(key).length !== 1
          )
            throw new Error('Use only the declared scenario review parameters once');
        const scenario = location.searchParams.get('scenario');
        if (!scenario || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(scenario))
          throw new Error('Select a declared scenario ID');
        if (preparing) {
          const path = location.searchParams.get('receipt'),
            claim = location.searchParams.get('claim'),
            sha256 = location.searchParams.get('sha256');
          if ((path !== null || claim !== null || sha256 !== null) && (!path || !claim || !sha256))
            throw new Error('Select receipt path, claim and inspected digest together');
          json(
            response,
            200,
            await prepareScenarioReview(
              root,
              selectedId,
              scenario,
              path && claim && sha256 ? { receipt: { path, claim, sha256 } } : {},
            ),
          );
        } else if (path === '/api/scenario-reviews') {
          json(response, 200, await listScenarioReviews(root, selectedId, scenario));
        } else {
          const recordId = path.slice('/api/scenario-reviews/'.length);
          if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(recordId))
            throw new Error('Use the original review record ID');
          const history = await listScenarioReviews(root, selectedId, scenario),
            found = history.records.find((entry) => entry.record.id === recordId);
          if (found) json(response, 200, { taskId: selectedId, scenarioId: scenario, ...found });
          else if (history.issues.length || history.truncated)
            json(response, 409, {
              error:
                'Review history is incomplete; absence of the original submission cannot be established',
            });
          else
            json(response, 404, {
              error:
                'No record with this submission ID was found; an in-flight request may still finish',
            });
        }
      } else if (
        (pathname === '/api/results' || pathname.startsWith('/api/results?')) &&
        selectedId !== undefined &&
        request.method === 'GET'
      ) {
        if (pathname.length > 4096) throw new Error('Result selection query is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        for (const key of query.keys())
          if (
            ![
              'work',
              'delivery',
              'goalCursor',
              'goalTurn',
              'execution',
              'receipt',
              'receiptDigest',
              'claim',
              'scenario',
              'candidate',
              'candidateDigest',
              'observation',
              'observationDigest',
            ].includes(key) ||
            query.getAll(key).length !== 1
          )
            throw new Error('Use only the declared result selection parameters once');
        json(response, 200, {
          ...(await reviewResults(root, selectedId, Object.fromEntries(query), {
            executions,
            hostTurns: hostConnection.turns,
          })),
          capabilities: {
            allowFeedback: options.allowFeedback ?? false,
            allowTaskWrites: options.allowTaskWrites ?? false,
            allowAttachments: options.allowAttachments ?? false,
            allowChecks: options.allowChecks ?? false,
            allowHostTurns: hostConnection.enabled,
          },
        });
      } else if (
        pathname === '/api/workspace/entry' &&
        id === undefined &&
        !taskRoute &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          workspace: await reviewWorkspaceEntry(root),
          allowTaskWrites: options.allowTaskWrites ?? false,
          allowWorkspaceSetup: options.allowWorkspaceSetup ?? false,
        });
      } else if (
        (pathname === '/api/workspace' || pathname === '/api/workspace?discover=1') &&
        id === undefined &&
        !taskRoute &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          workspace: await reviewWorkspace(root, pathname.endsWith('?discover=1')),
          allowTaskWrites: options.allowTaskWrites ?? false,
          allowWorkspaceSetup: options.allowWorkspaceSetup ?? false,
          allowSourceRelocation: options.allowSourceRelocation ?? false,
        });
      } else if (
        pathname === '/api/check-catalog' &&
        id === undefined &&
        !taskRoute &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          ...(await reviewCheckCatalog(root)),
          allowCheckWrites: options.allowCheckWrites ?? false,
        });
      } else if (
        (pathname === '/api/check-references' || pathname.startsWith('/api/check-references?')) &&
        id === undefined &&
        !taskRoute &&
        request.method === 'GET'
      ) {
        if (pathname.length > 2048) throw new Error('Check reference query is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        for (const key of query.keys())
          if (!['check', 'after'].includes(key) || query.getAll(key).length !== 1)
            throw new Error('Invalid check reference query');
        json(
          response,
          200,
          await reviewCheckReferences(
            root,
            query.get('check') ?? '',
            query.has('after') ? query.get('after')! : undefined,
          ),
        );
      } else if (
        pathname === '/api/source-locations' &&
        id === undefined &&
        !taskRoute &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          ...(await sourceLocationCatalog(root)),
          allowSourceRegistration: options.allowSourceRegistration ?? false,
          allowSourceRelocation: options.allowSourceRelocation ?? false,
        });
      } else if (sourceRegistering) {
        json(
          response,
          200,
          pathname.endsWith('/inputs')
            ? await workspaceInputs(root, await body(request), true)
            : pathname.endsWith('/preview')
              ? await previewSourceRegistration(root, await body(request))
              : await saveSourceRegistration(root, await body(request)),
        );
      } else if (sourceWriting) {
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewSourceLocation(root, await body(request))
            : await saveSourceLocation(root, await body(request)),
        );
      } else if (checkWriting) {
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewCheckDefinition(root, await body(request))
            : await saveCheckDefinition(root, await body(request)),
        );
      } else if (
        pathname === '/api/workspace-definition' &&
        id === undefined &&
        !taskRoute &&
        request.method === 'GET'
      ) {
        try {
          const current = await workspaceConfiguration(root);
          const configured = current.config !== null;
          const canCreate = Boolean(options.allowWorkspaceSetup && options.allowCheckWrites);
          const canReplace =
            canCreate && Boolean(options.allowSourceRegistration && options.allowSourceRelocation);
          json(response, 200, {
            state: configured ? 'valid' : 'absent',
            allowApply: configured ? canReplace : canCreate,
            configDigest: null,
            ...(configured ? await exportWorkspaceDefinition(root) : {}),
          });
        } catch (error) {
          json(response, 200, {
            state: 'invalid',
            allowApply: false,
            configDigest: null,
            issue: errorResult(error, 'review').error,
          });
        }
      } else if (workspaceDefinitionWriting) {
        const input = await body(request, 1024 * 1024);
        const creating =
          input !== null &&
          typeof input === 'object' &&
          !Array.isArray(input) &&
          'expectedConfigDigest' in input &&
          input.expectedConfigDigest === null;
        if (!creating && !(options.allowSourceRegistration && options.allowSourceRelocation)) {
          json(response, 403, {
            error:
              'Replacing project configuration also requires source registration and relocation capabilities',
          });
        } else {
          json(
            response,
            200,
            pathname.endsWith('/preview')
              ? await previewWorkspaceDefinition(root, input)
              : await applyWorkspaceDefinition(root, input),
          );
        }
      } else if (workspaceWriting) {
        json(
          response,
          200,
          pathname.endsWith('/inputs')
            ? await workspaceInputs(root, await body(request))
            : pathname.endsWith('/preview')
              ? await previewWorkspaceSetup(root, await body(request))
              : await createWorkspaceConfiguration(root, await body(request)),
        );
      } else if (
        (pathname === '/api/materials' || pathname.startsWith('/api/materials?')) &&
        selectedId !== undefined &&
        request.method === 'GET'
      ) {
        if (new URL(pathname, origin).search)
          throw new Error('Material inspection does not accept selectors');
        json(response, 200, await reviewMaterials(root, selectedId));
      } else if (
        selectedId !== undefined &&
        /^\/api\/agreement\/proposals(?:[/?]|$)/.test(pathname)
      ) {
        const url = new URL(pathname, origin);
        if (url.search)
          throw new Error('Requirement proposal requests do not accept query selectors');
        const submission = /^\/api\/agreement\/proposals\/submissions\/([^/]+)$/.exec(pathname);
        if (pathname === '/api/agreement/proposals' && request.method === 'GET')
          json(response, 200, await requirementProposalCandidates(root, selectedId));
        else if (pathname === '/api/agreement/proposals/read' && request.method === 'POST')
          json(response, 200, {
            ...(await readRequirementProposal(root, selectedId, await body(request))),
            allowTaskWrites: options.allowTaskWrites ?? false,
          });
        else if (pathname === '/api/agreement/proposals/preview' && request.method === 'POST')
          json(
            response,
            200,
            await previewRequirementAdoption(root, selectedId, await body(request)),
          );
        else if (pathname === '/api/agreement/proposals/save' && request.method === 'POST')
          json(response, 200, await saveRequirementAdoption(root, selectedId, await body(request)));
        else if (submission && request.method === 'GET')
          json(response, 200, await readRequirementSubmission(root, selectedId, submission[1]!));
        else throw new Error('Unsupported requirement proposal endpoint or method');
      } else if (
        pathname === '/api/recovery' &&
        selectedId !== undefined &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          ...(await reviewTaskRecovery(root, selectedId)),
          allowTaskWrites: options.allowTaskWrites ?? false,
        });
      } else if (
        pathname === '/api/recovery' &&
        selectedId !== undefined &&
        request.method === 'POST'
      ) {
        json(response, 200, await saveTaskRecovery(root, selectedId, await body(request)));
      } else if (pathname === '/api/agreement' && request.method === 'GET') {
        json(response, 200, {
          ...(await reviewAgreement(root, selectedId)),
          allowTaskWrites: options.allowTaskWrites ?? false,
        });
      } else if (
        selectedId !== undefined &&
        request.method === 'GET' &&
        /^\/api\/plan\/saves\/[a-f0-9-]{36}$/.test(pathname)
      ) {
        json(
          response,
          200,
          await readReviewPlanSave(root, selectedId, pathname.split('/').at(-1)!),
        );
      } else if (pathname === '/api/plan' && selectedId !== undefined && request.method === 'GET') {
        json(response, 200, {
          ...(await reviewPlan(root, selectedId)),
          allowTaskWrites: options.allowTaskWrites ?? false,
        });
      } else if (
        pathname === '/api/scenarios' &&
        selectedId !== undefined &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          ...(await reviewScenarios(root, selectedId)),
          allowTaskWrites: options.allowTaskWrites ?? false,
        });
      } else if (scenarioWriting) {
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewScenarios(root, selectedId!, await body(request))
            : await saveScenarios(root, selectedId!, await body(request)),
        );
      } else if (planWriting) {
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewReviewPlan(root, selectedId!, await body(request))
            : pathname === '/api/plan/saves'
              ? await saveRecordedReviewPlan(root, selectedId!, await body(request))
              : pathname === '/api/plan/saves/seal'
                ? await sealReviewPlanSave(root, selectedId!, await body(request))
                : await saveReviewPlan(root, selectedId!, await body(request)),
        );
      } else if (
        selectedId !== undefined &&
        pathname === '/api/progress' &&
        request.method === 'GET'
      ) {
        json(response, 200, {
          ...(await reviewTaskProgress(root, selectedId)),
          allowTaskWrites: options.allowTaskWrites ?? false,
        });
      } else if (
        selectedId !== undefined &&
        pathname === '/api/progress' &&
        request.method === 'POST'
      ) {
        json(response, 200, await saveTaskProgress(root, selectedId, await body(request)));
      } else if (taskWriting) {
        json(response, 200, await saveReviewAgreement(root, selectedId, await body(request)));
      } else if (
        id === undefined &&
        !taskRoute &&
        /^\/api\/tasks(?:\?.*)?$/.test(pathname) &&
        request.method === 'GET'
      ) {
        if (pathname.length > 2048) throw new Error('Task page query is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        for (const key of query.keys())
          if (!['after', 'limit', 'q', 'state'].includes(key) || query.getAll(key).length !== 1)
            throw new Error('Use only one after cursor, limit, search text and recorded state');
        const state = query.has('state')
          ? taskQueueStateSchema.parse(query.get('state'))
          : undefined;
        if (query.has('q') && !query.get('q')!.trim()) throw new Error('Enter search text');
        const limit = query.get('limit');
        if (limit !== null && !/^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$/.test(limit))
          throw new Error('Page limit must be 1..200');
        json(
          response,
          200,
          await (
            query.has('q') || state !== undefined
              ? searchTasks.bind(null, root, query.get('q') ?? '')
              : listTasks.bind(null, root)
          )({
            ...(limit === null ? {} : { limit: Number(limit) }),
            ...(query.has('after') ? { after: query.get('after')! } : {}),
            ...(state === undefined ? {} : { state }),
          }),
        );
      } else if (selectedId === undefined) {
        json(response, 404, { error: 'Select a task from the workspace browser' });
      } else if (/^\/api\/execution-plan(?:\?.*)?$/.test(pathname) && request.method === 'GET') {
        if (pathname.length > 2048) throw new Error('Execution query is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        for (const key of query.keys())
          if (
            !['claim', 'scenario', 'verification', 'work', 'candidate'].includes(key) ||
            query.getAll(key).length !== 1
          )
            throw new Error(
              'Use only one claim, optional scenario, original verification, AI work and candidate',
            );
        json(response, 200, {
          preview: await previewReviewExecution(
            root,
            selectedId,
            query.get('claim') || undefined,
            query.has('scenario') ? query.get('scenario')! : undefined,
            query.has('verification') ? JSON.parse(query.get('verification')!) : undefined,
            query.has('work') ? JSON.parse(query.get('work')!) : undefined,
            query.has('candidate') ? JSON.parse(query.get('candidate')!) : undefined,
          ),
          allowChecks: options.allowChecks ?? false,
        });
      } else if (
        (pathname.startsWith('/api/test-comparison?') ||
          pathname.startsWith('/api/diagnostic-comparison?')) &&
        request.method === 'GET'
      ) {
        if (pathname.length > 4096) throw new Error('Comparison query is too long');
        const query = new URLSearchParams(pathname.slice(pathname.indexOf('?') + 1));
        for (const key of query.keys())
          if (!['left', 'right'].includes(key) || query.getAll(key).length !== 1)
            throw new Error('Use each comparison selection once');
        json(
          response,
          200,
          await (
            pathname.startsWith('/api/diagnostic-comparison?')
              ? compareReceiptDiagnostics
              : compareReceiptTests
          )(
            root,
            selectedId,
            JSON.parse(query.get('left') ?? 'null'),
            JSON.parse(query.get('right') ?? 'null'),
          ),
        );
      } else if (
        /^\/api\/execution-observations\/[a-f0-9-]{36}$/.test(pathname) &&
        request.method === 'GET'
      ) {
        json(response, 200, await executionObservations(root, selectedId, pathname.split('/')[3]!));
      } else if (pathname === '/api/executions' && request.method === 'GET') {
        json(response, 200, await executions.list(selectedId));
      } else if (pathname === '/api/executions' && request.method === 'POST') {
        json(response, 202, await executions.start(selectedId, await body(request)));
      } else if (/^\/api\/executions\/[^/]+(?:\/cancel)?$/.test(pathname)) {
        const match = /^\/api\/executions\/([^/]+)(\/cancel)?$/.exec(pathname)!;
        if (match[2] && request.method === 'POST') {
          const input = await body(request);
          if (
            !input ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            Object.keys(input).length
          )
            throw new Error('Cancellation accepts an empty object');
          json(response, 200, await executions.cancel(selectedId, match[1]!));
        } else if (!match[2] && request.method === 'GET')
          json(response, 200, await executions.inspect(selectedId, match[1]!));
        else json(response, 405, { error: 'Method not allowed' });
      } else if (pathname === '/api/work-summary' && request.method === 'GET') {
        const observedAt = new Date().toISOString();
        const reads = await Promise.allSettled([
          delivery(root, selectedId),
          taskHostWork(selectedId).then(async (index) => ({
            ...index,
            investigationSummary: await investigationSummary(root, selectedId, index),
          })),
        ]);
        const snapshot = reads[0].status === 'fulfilled' ? reads[0].value.delivery : null;
        const activity = reads[1].status === 'fulfilled' ? reads[1].value : null;
        // Match the existing JSON overview/activity reads consumed by the browser:
        // omit optional undefined fields without widening the shared navigation types.
        const projection = JSON.parse(
          JSON.stringify({
            taskId: selectedId,
            base: taskRoute ? `/tasks/${selectedId}` : '',
            snapshot,
            view: snapshot
              ? reviewOverview(snapshot, {
                  workItems: true,
                  hostTurns: hostConnection.enabled,
                  taskWrites: options.allowTaskWrites ?? false,
                  checks: options.allowChecks ?? false,
                  attachments: options.allowAttachments ?? false,
                  feedback: options.allowFeedback ?? false,
                })
              : null,
            activity,
            locale,
            observedAt,
            readState: snapshot && activity ? 'ready' : 'unavailable',
          }),
        ) as Parameters<typeof homeWorkSummary>[0];
        json(response, 200, homeWorkSummary(projection));
      } else if (pathname === '/api/host-work' && request.method === 'GET') {
        const index = await taskHostWork(selectedId);
        const investigation = await investigationSummary(root, selectedId, index);
        json(response, 200, {
          ...index,
          investigationSummary: investigation,
          allowHostTurns: hostConnection.enabled,
        });
      } else if (pathname === '/api/host-turns/skill-choices' && request.method === 'GET') {
        json(response, 200, await taskNativeSkillChoices(root, selectedId));
      } else if (pathname === '/api/host-turns' && request.method === 'GET') {
        const connection = hostConnection.status();
        json(response, 200, {
          enabled: hostConnection.enabled && connection.localProcess?.state !== 'stopped',
          connection: {
            allowSetup: connection.allowSetup,
            allowLocalStart: connection.allowLocalStart,
            localInstallation: connection.localInstallation,
            localAttempt: connection.localAttempt,
            localAttempts: connection.localAttempts,
            attempt: connection.attempt,
            endpoint: connection.endpoint,
            localProcess: connection.localProcess ?? null,
            authentication: connection.authentication,
            executionLifetime: connection.executionLifetime,
          },
          allowCreate: hostConnection.allowCreate && connection.localProcess?.state !== 'stopped',
          ...(connection.localProcess ? { localProcess: connection.localProcess } : {}),
          endpoint: hostConnection.turns.endpoint?.path ?? null,
          ...(await hostSessionScopes(root, selectedId, { includeIntent: true })),
          investigationDelegation: await owner.investigations.summary(selectedId),
          ...(await owner.inquiries.summary(selectedId)),
          ...(await deliverySummary(selectedId)),
          note: hostConnection.turns.note,
        });
      } else if (pathname === '/api/host-session-creations' && request.method === 'POST') {
        json(
          response,
          200,
          await hostConnection.turns.createSession(selectedId, await body(request)),
        );
      } else if (
        /^\/api\/host-session-creations\/[a-f0-9-]{36}$/.test(pathname) &&
        request.method === 'GET'
      ) {
        json(
          response,
          200,
          await inspectHostSessionCreation(root, selectedId, pathname.split('/')[3]!),
        );
      } else if (pathname === '/api/host-turns/sessions' && request.method === 'POST') {
        json(response, 200, await hostConnection.turns.sessions(selectedId, await body(request)));
      } else if (pathname === '/api/host-turns/preview' && request.method === 'POST') {
        const preview = await hostConnection.turns.prepare(selectedId, await body(request));
        json(response, 200, { ...preview, inquiry: requirementInquiryAvailability(preview) });
      } else if (pathname === '/api/host-turns' && request.method === 'POST') {
        json(response, 202, await hostConnection.turns.start(selectedId, await body(request)));
      } else if (
        /^\/api\/host-turns\/[a-f0-9-]{36}\/inputs$/.test(pathname) &&
        request.method === 'GET'
      ) {
        json(response, 200, await inspectHostInputs(root, selectedId, pathname.split('/')[3]!));
      } else if (
        /^\/api\/host-turns\/[a-f0-9-]{36}(?:\/(reply|interrupt|reconcile))?$/.test(pathname)
      ) {
        const parts = pathname.split('/'),
          operation = parts[3]!;
        if (parts[4] === 'reply' && request.method === 'POST')
          json(
            response,
            200,
            await hostConnection.turns.reply(selectedId, operation, await body(request)),
          );
        else if (parts[4] === 'interrupt' && request.method === 'POST')
          json(
            response,
            200,
            await hostConnection.turns.interrupt(selectedId, operation, await body(request)),
          );
        else if (parts[4] === 'reconcile' && request.method === 'POST')
          json(
            response,
            200,
            await hostConnection.turns.reconcile(selectedId, operation, await body(request)),
          );
        else if (!parts[4] && request.method === 'GET')
          json(response, 200, await hostConnection.turns.inspect(selectedId, operation));
        else json(response, 405, { error: 'Method not allowed' });
      } else if (pathname === '/api/host-sessions' && request.method === 'GET') {
        json(response, 200, {
          ...(await hostSessionScopes(root, selectedId)),
          allowHostRead: options.allowHostRead ?? false,
          claudeReadAvailable: options.allowHostRead === true && Boolean(options.claudeSdk),
        });
      } else if (hostReading) {
        json(
          response,
          200,
          await listHostSessions(
            root,
            selectedId,
            await body(request),
            options.claudeSdk ? { claudeSdk: options.claudeSdk } : {},
          ),
        );
      } else if (/^\/api\/host-continuation\?/.test(pathname) && request.method === 'GET') {
        if (pathname.length > 2048) throw new Error('Host continuation query is too long');
        const query = new URLSearchParams(pathname.slice(pathname.indexOf('?') + 1));
        for (const key of query.keys())
          if (
            ![
              'host',
              'session',
              'id',
              'digest',
              'focus',
              'source',
              'feedback',
              'feedbackSelection',
              'scenario',
              'verification',
              'workItem',
              'purpose',
              'investigation',
              'investigationPrevious',
              'requirementInvestigation',
            ].includes(key) ||
            query.getAll(key).length !== 1
          )
            throw new Error('Invalid host continuation selector');
        json(
          response,
          200,
          await prepareHostContinuation(root, selectedId, {
            host: query.get('host') ?? '',
            ...(query.has('source') ? { source: query.get('source')! } : {}),
            session: query.get('session') ?? '',
            ...(query.has('id') ? { id: query.get('id')! } : {}),
            ...(query.has('digest') ? { expectedDigest: query.get('digest')! } : {}),
            ...(query.has('focus') ? { focus: query.get('focus')! } : {}),
            ...(query.has('purpose') ? { purpose: query.get('purpose')! } : {}),
            ...(query.has('investigation')
              ? { investigation: JSON.parse(query.get('investigation')!) }
              : {}),
            ...(query.has('investigationPrevious')
              ? { investigationPrevious: JSON.parse(query.get('investigationPrevious')!) }
              : {}),
            ...(query.has('requirementInvestigation')
              ? { requirementInvestigation: JSON.parse(query.get('requirementInvestigation')!) }
              : {}),
            ...(query.has('feedback') ? { feedback: query.get('feedback')! } : {}),
            ...(query.has('feedbackSelection')
              ? { feedbackSelection: JSON.parse(query.get('feedbackSelection')!) }
              : {}),
            ...(query.has('scenario') ? { scenario: query.get('scenario')! } : {}),
            ...(query.has('workItem') ? { workItem: JSON.parse(query.get('workItem')!) } : {}),
            ...(query.has('verification')
              ? { verification: JSON.parse(query.get('verification')!) }
              : {}),
            locale: locale,
          }),
        );
      } else if (/^\/api\/host-operations\/[^/]+$/.test(pathname) && request.method === 'GET') {
        json(
          response,
          200,
          await inspectHostContinuation(root, selectedId, pathname.split('/').at(-1)!),
        );
      } else if (/^\/api\/continuation(?:\?.*)?$/.test(pathname) && request.method === 'GET') {
        if (pathname.length > 2048) throw new Error('Continuation query is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        for (const key of query.keys())
          if (
            ![
              'focus',
              'digest',
              'feedback',
              'feedbackSelection',
              'scenario',
              'verification',
              'workItem',
              'purpose',
              'investigation',
              'investigationPrevious',
              'requirementInvestigation',
            ].includes(key) ||
            query.getAll(key).length !== 1
          )
            throw new Error('Use each continuation selector only once');
        const digest = query.get('digest');
        if (digest !== null && !/^[a-f0-9]{64}$/.test(digest))
          throw new Error('Invalid continuation digest');
        json(
          response,
          200,
          await taskHandoff(root, selectedId, {
            locale: locale,
            ...(query.get('focus') ? { focus: query.get('focus')! } : {}),
            ...(query.has('purpose') ? { purpose: query.get('purpose')! } : {}),
            ...(query.has('investigation')
              ? { investigation: JSON.parse(query.get('investigation')!) }
              : {}),
            ...(query.has('investigationPrevious')
              ? { investigationPrevious: JSON.parse(query.get('investigationPrevious')!) }
              : {}),
            ...(query.has('requirementInvestigation')
              ? { requirementInvestigation: JSON.parse(query.get('requirementInvestigation')!) }
              : {}),
            ...(query.has('feedback') ? { feedback: query.get('feedback')! } : {}),
            ...(query.has('feedbackSelection')
              ? { feedbackSelection: JSON.parse(query.get('feedbackSelection')!) }
              : {}),
            ...(query.has('scenario') ? { scenario: query.get('scenario')! } : {}),
            ...(query.has('workItem') ? { workItem: JSON.parse(query.get('workItem')!) } : {}),
            ...(query.has('verification')
              ? { verification: JSON.parse(query.get('verification')!) }
              : {}),
            ...(digest === null ? {} : { expectedDigest: digest }),
          }),
        );
      } else if (pathname === '/api/attachment' && request.method === 'GET') {
        json(response, 200, {
          ...(await reviewAttachment(root, selectedId)),
          allowAttachments: options.allowAttachments ?? false,
        });
      } else if (
        selectedId !== undefined &&
        request.method === 'GET' &&
        /^\/api\/(candidates|candidate-observations)(?:\/[a-f0-9-]{36})?$/.test(pathname)
      ) {
        const [, , kind, record] = pathname.split('/');
        json(
          response,
          200,
          kind === 'candidates'
            ? record
              ? await readCandidate(root, selectedId, record)
              : await listCandidates(root, selectedId, { limit: 20 })
            : record
              ? await readCandidateObservation(root, selectedId, record)
              : await listCandidateObservations(root, selectedId, { limit: 20 }),
        );
      } else if (attachmentWriting && pathname.startsWith('/api/candidates')) {
        const input = await body(request);
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewCandidate(root, selectedId!, input)
            : await saveCandidate(root, selectedId!, input),
        );
      } else if (attachmentWriting && pathname.startsWith('/api/candidate-observations')) {
        const input = await body(request);
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewCandidateObservation(root, selectedId!, input)
            : await saveCandidateObservation(root, selectedId!, input),
        );
      } else if (attachmentWriting) {
        json(
          response,
          200,
          pathname.endsWith('/preview')
            ? await previewAttachment(root, selectedId, await body(request))
            : await saveAttachment(root, selectedId, await body(request)),
        );
      } else if (
        pathname === '/api/scenario-observations' &&
        selectedId !== undefined &&
        request.method === 'GET'
      ) {
        json(response, 200, await reviewScenarioObservations(root, selectedId));
      } else if (pathname === '/api/observations' && request.method === 'GET') {
        json(response, 200, await evidenceIndex(root, selectedId));
      } else if (
        /^\/api\/observations\/[a-f0-9-]{36}$/.test(pathname) &&
        request.method === 'GET'
      ) {
        json(response, 200, await inspectObservation(root, selectedId, pathname.split('/')[3]!));
      } else if (
        /^\/api\/observations\/[a-f0-9-]{36}\/artifacts\/[0-7]\?digest=[a-f0-9]{64}$/.test(
          pathname,
        ) &&
        request.method === 'GET'
      ) {
        const match =
          /^\/api\/observations\/([^/]+)\/artifacts\/([0-7])\?digest=([a-f0-9]{64})$/.exec(
            pathname,
          )!;
        const artifact = await observationArtifact(
          root,
          selectedId,
          match[1]!,
          Number(match[2]),
          match[3]!,
        );
        response.setHeader('content-security-policy', "default-src 'none'; sandbox");
        response.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': `attachment; filename="${artifact.filename}"`,
          'content-length': artifact.bytes.length,
        });
        response.end(artifact.bytes);
      } else if (
        /^\/api\/receipt-artifacts(?:\/\d{1,6}\/\d{1,6})?\?/.test(pathname) &&
        request.method === 'GET'
      ) {
        if (pathname.length > 2048) throw new Error('Receipt artifact query is too long');
        const route = pathname.slice(0, pathname.indexOf('?'));
        const query = new URLSearchParams(pathname.slice(pathname.indexOf('?') + 1));
        const file = /^\/api\/receipt-artifacts\/(\d{1,6})\/(\d{1,6})$/.exec(route!);
        for (const key of query.keys())
          if (
            !(
              file
                ? ['receipt', 'digest', 'preview', 'operation', 'operationDigest', 'junit']
                : ['receipt', 'operation']
            ).includes(key) ||
            query.getAll(key).length !== 1
          )
            throw new Error('Use only the declared receipt artifact parameters once');
        if (!file)
          json(
            response,
            200,
            await inspectReceiptArtifacts(
              root,
              selectedId,
              query.get('receipt') ?? '',
              query.get('operation') ?? undefined,
            ),
          );
        else {
          const preview = query.get('preview');
          const junit = query.get('junit');
          if (junit !== null && (junit !== '1' || preview !== null))
            throw new Error('JUnit must be 1, without preview');
          if (preview !== null && preview !== '1') throw new Error('Preview must be 1 or omitted');
          const result = await receiptArtifact(
            root,
            selectedId,
            query.get('receipt') ?? '',
            Number(file[1]),
            Number(file[2]),
            query.get('digest') ?? '',
            preview === '1',
            query.get('operation') ?? undefined,
            query.get('operationDigest') ?? undefined,
            junit === '1',
          );
          if (junit === '1') {
            json(response, 200, result.junit);
            return;
          }
          response.setHeader('content-security-policy', "default-src 'none'; sandbox");
          response.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-disposition': `attachment; filename="${result.filename}"`,
            'content-length': result.bytes.length,
            'x-clinx-artifact-bytes': result.totalBytes,
            'x-clinx-preview-truncated': String(result.previewTruncated),
          });
          response.end(result.bytes);
        }
      } else if (pathname === '/api/receipts' && request.method === 'GET') {
        json(response, 200, await receiptIndex(root, selectedId));
      } else if (
        (pathname === '/api/saved-context' || pathname.startsWith('/api/saved-context?')) &&
        request.method === 'GET'
      ) {
        if (new URL(pathname, origin).search)
          throw new Error('Saved task context does not accept selectors');
        json(response, 200, await reviewSavedContext(root, selectedId));
      } else if (/^\/api\/delivery(?:\?.*)?$/.test(pathname) && request.method === 'GET') {
        let requested = selection;
        if (pathname.includes('?')) {
          if (pathname.length > 8192) throw new Error('Evidence selection query is too long');
          const query = new URLSearchParams(pathname.slice(pathname.indexOf('?') + 1));
          for (const key of query.keys())
            if (!['receipt', 'claim'].includes(key) || query.getAll(key).length !== 1)
              throw new Error('Use only one receipt and claim');
          requested = {};
          for (const key of ['receipt', 'claim'] as const) {
            const value = query.get(key);
            if (value !== null && value !== '') {
              if (!value.trim()) throw new Error('Evidence selection must not be blank');
              requested[key] = value;
            }
          }
        }
        const result = await delivery(root, selectedId, requested);
        json(response, 200, {
          ...result,
          html: renderDeliveryHtml(result.delivery, locale),
          overview: reviewOverview(result.delivery, {
            workItems: true,
            hostTurns: hostConnection.enabled,
            taskWrites: options.allowTaskWrites ?? false,
            checks: options.allowChecks ?? false,
            attachments: options.allowAttachments ?? false,
            feedback: options.allowFeedback ?? false,
          }),
          allowFeedback: options.allowFeedback ?? false,
        });
      } else if (
        /^\/api\/feedback\/([a-zA-Z0-9][a-zA-Z0-9._-]{0,95})\/handoff(?:\?.*)?$/.test(pathname) &&
        request.method === 'GET'
      ) {
        const location = new URL(pathname, origin);
        const query = location.searchParams;
        if (
          pathname.length > 512 ||
          query.getAll('sequence').length !== 1 ||
          !/^[1-9][0-9]{0,2}$/.test(query.get('sequence')!) ||
          [...query.keys()].some(
            (key) => !['sequence', 'digest'].includes(key) || query.getAll(key).length !== 1,
          )
        )
          throw new Error('Select one feedback sequence and optional inspected digest');
        const recordId = location.pathname.split('/')[3]!;
        json(
          response,
          200,
          await feedbackHandoff(root, selectedId, recordId, {
            locale: locale,
            expectedSequence: Number(query.get('sequence')),
            ...(query.has('digest') ? { expectedDigest: query.get('digest')! } : {}),
          }),
        );
      } else if (/^\/api\/working-changes(?:\?.*)?$/.test(pathname) && request.method === 'GET') {
        if (pathname.length > 8192) throw new Error('Working change selection is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        if (
          [...query.keys()].some(
            (key) =>
              !['operation', 'snapshot', 'path'].includes(key) || query.getAll(key).length !== 1,
          )
        )
          throw new Error('Select one working change snapshot');
        json(response, 200, await workingChanges(root, selectedId, Object.fromEntries(query)));
      } else if (/^\/api\/code-review(?:\?.*)?$/.test(pathname) && request.method === 'GET') {
        if (pathname.length > 4096) throw new Error('Code review selection is too long');
        const query = new URLSearchParams(
          pathname.includes('?') ? pathname.slice(pathname.indexOf('?') + 1) : '',
        );
        if (
          query.getAll('selection').length !== 1 ||
          [...query.keys()].some((key) => key !== 'selection')
        )
          throw new Error('Select one recorded code change');
        json(response, 200, {
          ...(await previewCodeReview(root, selectedId, JSON.parse(query.get('selection')!))),
          allowFeedback: options.allowFeedback ?? false,
        });
      } else if (pathname === '/api/code-review' && request.method === 'POST') {
        json(response, 200, await addCodeReviewFeedback(root, selectedId, await body(request)));
      } else if (pathname === '/api/feedback' && request.method === 'POST') {
        json(response, 200, await addFeedback(root, selectedId, await body(request)));
      } else if (pathname === '/api/result-feedback' && request.method === 'POST') {
        const input = await body(request);
        try {
          json(response, 200, await addResultFeedback(root, selectedId, input));
        } catch (error) {
          const detail = errorResult(error, 'review');
          json(response, /already exists|[Ll]ock/.test(detail.error) ? 409 : 400, {
            ...detail,
            ...((await resultFeedbackNotRecorded(root, selectedId, input))
              ? { notRecorded: true, taskId: selectedId, input }
              : {}),
          });
        }
      } else if (/^\/api\/feedback\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(pathname)) {
        const recordId = pathname.slice('/api/feedback/'.length);
        if (request.method === 'GET') {
          try {
            json(response, 200, await listFeedback(root, selectedId, recordId));
          } catch (error) {
            if (!(await feedbackNotRecorded(root, selectedId, recordId))) throw error;
            json(response, 404, {
              error: 'No saved feedback with this ID was found',
              notRecorded: true,
              taskId: selectedId,
              id: recordId,
            });
          }
        } else if (request.method === 'PATCH')
          json(
            response,
            200,
            await updateFeedback(root, selectedId, recordId, await body(request)),
          );
        else json(response, 405, { error: 'Method not allowed' });
      } else json(response, 404, { error: 'Unknown review endpoint' });
    } catch (error) {
      const detail = errorResult(error, 'review');
      if (!response.destroyed)
        json(
          response,
          /changed since|[Ll]ock|Task ID already exists|Workspace configuration already exists|Operation ID already exists|Observation ID already exists|Another operation/.test(
            detail.error,
          )
            ? 409
            : 400,
          error instanceof SourceRegistrationNotRecorded
            ? {
                ...detail,
                registration: { state: 'not-recorded', input: error.input },
              }
            : error instanceof SourceLocationNotRecorded
              ? {
                  ...detail,
                  relocation: { state: 'not-recorded', input: error.input },
                }
              : error instanceof TaskRecoveryNotRecorded
                ? {
                    ...detail,
                    recovery: {
                      taskId: error.taskId,
                      submission: error.input.submission,
                      expectedHistoryDigest: error.input.expectedHistoryDigest,
                      expectedConfigDigest: error.input.expectedConfigDigest,
                      state: 'not-recorded',
                    },
                  }
                : detail,
        );
    } finally {
      if (savedReading) activeSavedReads--;
      else active--;
      releaseRequest();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 1000;
  server.maxRequestsPerSocket = 100;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    lease.release();
    if (!existingOwner) {
      try {
        await owner.stop();
      } catch (cleanupError) {
        throw new AggregateError(
          [error, cleanupError],
          'Interface startup and owner cleanup failed',
        );
      }
    }
    throw error;
  }
  const address = server.address();
  let finish!: () => void;
  let fail!: (error: unknown) => void;
  const closed = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // Either stop() or closed may be the caller's observation handle. Preserve
  // rejection on both without producing an unhandled second notification.
  void closed.catch(() => {});
  let stopPromise: Promise<void> | undefined;
  const closeInterface = () => {
    if (!stopPromise) {
      stopPromise = (async () => {
        stopping = true;
        try {
          await new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
            server.closeAllConnections();
          });
        } finally {
          // Finish in-flight mutations even when HTTP shutdown reported failure.
          while (active || activeSavedReads)
            await new Promise((resolve) => setTimeout(resolve, 10));
          try {
            await closeProductTeamRuntime(productTeams);
          } finally {
            lease.release();
          }
        }
      })();
      void stopPromise.then(finish, fail);
    }
    return stopPromise;
  };
  lease.registerClose(closeInterface);
  if (!address || typeof address === 'string') {
    const error = new Error('Missing local review address');
    const failures: unknown[] = [error];
    try {
      await closeInterface();
    } catch (cleanupError) {
      failures.push(cleanupError);
    }
    if (!existingOwner) {
      try {
        await owner.stop();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    if (failures.length > 1)
      throw new AggregateError(failures, 'Interface address and cleanup failed');
    throw error;
  }
  origin = `http://127.0.0.1:${address.port}`;
  if (owner.state !== 'running') {
    await closeInterface();
    throw new Error('Workbench stopped while opening its interface');
  }
  return {
    owner,
    closeInterface,
    url: `${origin}/#token=${token}`,
    origin,
    taskId: id ?? null,
    allowFeedback: options.allowFeedback ?? false,
    allowTeamWrites: options.allowTeamWrites ?? false,
    allowAttachments: options.allowAttachments ?? false,
    allowHostRead: options.allowHostRead ?? false,
    allowHostSetup: options.allowHostSetup ?? false,
    allowLocalHostStart: hostConnection.status().allowLocalStart,
    get ownsCodexHost() {
      return owner.ownsCodexHost;
    },
    get allowHostTurns() {
      return hostConnection.enabled;
    },
    get allowHostCreate() {
      return hostConnection.allowCreate;
    },
    allowTaskWrites: options.allowTaskWrites ?? false,
    allowChecks: options.allowChecks ?? false,
    allowWorkspaceSetup: options.allowWorkspaceSetup ?? false,
    allowSourceRegistration: options.allowSourceRegistration ?? false,
    allowSourceRelocation: options.allowSourceRelocation ?? false,
    allowCheckWrites: options.allowCheckWrites ?? false,
    stop: owner.stop,
    closed,
  };
}
