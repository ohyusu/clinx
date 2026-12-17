import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { setup } from './requirement-proposal-fixture.mjs';
import { json, put } from './helpers.mjs';
import { barrier, waitFor, call } from './investigation-delegation-fixture.mjs';
import { sha256 } from '../dist/files.js';
import { socketIdentity } from '../dist/codex-socket.js';
import { reviewHostTurns } from '../dist/review-host-turns.js';
import { hostDirectory } from '../dist/host-sessions.js';
import { investigationDelegations } from '../dist/investigation-delegation.js';
import { requirementInquiries } from '../dist/requirement-inquiry.js';
import { startReview } from '../dist/review.js';

export { barrier, waitFor, call };

// Original protocol fixture only: no model, repository command, business service
// or prewritten native result. Actual host operations archive every received turn,
// and the production local reader captures the declared source bytes itself.
export async function inquiryFixture(t, options = {}) {
  const cleanups = [];
  const s = await setup({ after: (fn) => cleanups.push(fn) });
  s.root = await realpath(s.root);
  await put(join(s.root, 'src/version.json'), '{"version":"2.4.1"}\n');
  await put(
    join(s.root, 'src/interface.txt'),
    'confirmation accepts requestId and returns status\n',
  );
  const configPath = join(s.root, 'clinx.config.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  config.checks[0].command = [
    process.execPath,
    '-e',
    'require("fs").writeFileSync("unexpected-execution", "bad")',
  ];
  await json(configPath, config);
  const questions = options.emptyQuestions
    ? []
    : [
        'Which version is declared by the current source?',
        'Should pending choices survive reconnect?',
      ];
  s.proposal = { ...s.proposal, questions };
  if (options.prepareFixture) await options.prepareFixture(s);
  const citation = {
    source: 'main',
    path: 'src/input.txt',
    sha256: sha256(await readFile(join(s.root, 'src/input.txt'))),
  };
  const business = {
    questionIndex: 1,
    classification: 'decision',
    answer: 'Both reconnect policies can be implemented; a business choice is still required.',
    impact: 'This determines whether a pending user action remains visible.',
    citations: [citation],
    options: [
      {
        id: 'preserve',
        label: 'Preserve the pending choice',
        tradeoff: 'Show a pending indicator',
      },
      {
        id: 'reset',
        label: 'Reset to the confirmed choice',
        tradeoff: 'The user may repeat an action',
      },
    ],
    recommendation: { option: 'preserve', reason: 'Avoid silently losing a pending user action.' },
  };
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cxri-')));
  const socket = join(directory, 's');
  const server = createServer(),
    wss = new WebSocketServer({ server });
  const clients = new Set(),
    calls = [],
    owners = [];
  const state = {
    starts: 0,
    reads: 0,
    resumes: 0,
    plans: 0,
    analyses: 0,
    creations: 0,
    session: randomUUID(),
    current: null,
    requests: [],
    error: null,
    sandbox: options.writable ? { type: 'workspaceWrite' } : { type: 'readOnly' },
    model: 'original-inquiry-fixture',
  };
  const send = (ws, value) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(value));
  };
  async function activeRequest() {
    const parent = join(s.root, '.clinx/browser-host-operations/change');
    const candidates = [];
    for (const id of await readdir(parent)) {
      const directory = join(parent, id);
      let request;
      try {
        request = JSON.parse(await readFile(join(directory, 'request.json'), 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      try {
        await readFile(join(directory, 'result.json'));
      } catch (error) {
        if (error.code === 'ENOENT') candidates.push(request);
        else throw error;
      }
    }
    if (candidates.length !== 1)
      throw new Error('Inquiry fixture requires one reserved native request');
    return candidates[0];
  }
  function stageFor(request) {
    return request.input.purpose === 'requirement'
      ? 'requirement'
      : request.input.purpose === 'investigate'
        ? request.input.investigationPrevious
          ? 'analysis'
          : 'investigate'
        : 'plan';
  }
  async function answer(ws, request, turn, stage) {
    if (options.beforeFinal) await options.beforeFinal({ s, state, request, turn, stage });
    let result, fence;
    if (stage === 'requirement') {
      fence = 'clinx-requirement-proposal';
      result = { ...s.proposal, basisDigest: request.input.expectedDigest };
    } else if (stage === 'plan') {
      state.plans++;
      fence = 'clinx-investigation-read-plan';
      const match = /Use these exact identity fields: (\{[^\n]+\})/.exec(request.input.instruction);
      if (!match) throw new Error('Inquiry planner did not receive its exact identities');
      const read =
        options.secondCycle && state.plans === 2 ? 'src/interface.txt' : 'src/version.json';
      result = {
        version: 1,
        kind: fence,
        ...JSON.parse(match[1]),
        steps:
          options.emptyPlan || (state.plans > 1 && !options.secondCycle)
            ? []
            : [
                {
                  id: state.plans === 1 ? 'read-version' : 'read-interface',
                  questionIndices: [0],
                  read: { capability: 'local-file', source: 'main', path: read },
                  requiresDecisions: [],
                  basis: [citation],
                  reason: 'Read the declared original source',
                  expectedEvidence: 'Literal bytes for the original technical question',
                  stopWhen: 'One bounded source file has been captured',
                },
              ],
      };
    } else {
      if (stage === 'analysis') state.analyses++;
      fence = 'clinx-investigation';
      const isFact = stage === 'analysis' || options.firstReportFact;
      const path =
        options.secondCycle && state.analyses === 2 ? 'src/interface.txt' : 'src/version.json';
      const evidence = isFact
        ? {
            source: 'main',
            path,
            sha256: sha256(await readFile(join(s.root, path))),
          }
        : citation;
      result = {
        version: 1,
        kind: fence,
        taskId: 'change',
        basisDigest: request.input.expectedDigest,
        summary:
          'An original technical question and a business decision remain separately visible.',
        findings: [
          {
            questionIndex: 0,
            classification: isFact ? 'fact' : 'follow-up',
            answer: isFact
              ? 'The declared local source was captured.'
              : 'The declared version needs local source inspection.',
            impact: 'A source observation is not a delivery or business verdict.',
            citations: [evidence],
          },
          business,
        ],
      };
    }
    if (options.transformResult)
      result = await options.transformResult({ s, state, request, turn, stage, result });
    send(ws, {
      method: 'item/completed',
      params: {
        threadId: state.session,
        turnId: turn,
        item: {
          type: 'agentMessage',
          id: 'answer-' + state.starts,
          phase: 'final_answer',
          text: '```' + fence + '\n' + JSON.stringify(result) + '\n```',
        },
      },
    });
    send(ws, {
      method: 'turn/completed',
      params: {
        threadId: state.session,
        turn: { id: turn, status: 'completed' },
      },
    });
  }
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on(
      'message',
      (bytes) =>
        void (async () => {
          const message = JSON.parse(bytes.toString());
          calls.push(message);
          const thread = {
            id: state.session,
            cwd: s.root,
            status: { type: 'idle' },
            canAcceptDirectInput: null,
          };
          if (message.method === 'initialize') send(ws, { id: message.id, result: {} });
          if (message.method === 'thread/list') {
            send(ws, {
              id: message.id,
              result: {
                data:
                  message.params?.cwd === s.root
                    ? [
                        {
                          ...thread,
                          name: '原创协议样例：需求调查',
                          preview:
                            'Synthetic protocol fixture; not a real model or delivery result.',
                          updatedAt: Math.floor(Date.now() / 1000),
                        },
                      ]
                    : [],
                nextCursor: null,
              },
            });
          }
          if (message.method === 'thread/start') {
            state.creations++;
            send(ws, {
              id: message.id,
              result: {
                thread,
                cwd: s.root,
                model: state.model,
                modelProvider: 'fixture',
                approvalPolicy: 'on-request',
                approvalsReviewer: 'user',
                sandbox: state.sandbox,
              },
            });
          }
          if (message.method === 'thread/read') {
            state.reads++;
            if (options.onRead) await options.onRead({ s, state, message });
            send(ws, { id: message.id, result: { thread } });
          }
          if (message.method === 'thread/resume') {
            state.resumes++;
            if (options.onResume) await options.onResume({ s, state, message });
            send(ws, {
              id: message.id,
              result: {
                thread,
                cwd: s.root,
                model: state.model,
                modelProvider: 'fixture',
                approvalPolicy: 'on-request',
                approvalsReviewer: 'user',
                sandbox: state.sandbox,
              },
            });
          }
          if (message.method === 'turn/start') {
            state.starts++;
            state.current = ws;
            const request = await activeRequest(),
              turn = 'inquiry-turn-' + state.starts,
              stage = stageFor(request);
            state.requests.push({ request, stage, resumes: state.resumes });
            if (options.onStart) await options.onStart({ s, state, request, turn, stage });
            if (options.lostStage === stage) {
              ws.terminate();
              return;
            }
            send(ws, { id: message.id, result: { turn: { id: turn, status: 'inProgress' } } });
            if (options.pendingStage === stage) {
              send(ws, {
                id: 'inquiry-approval-' + state.starts,
                method: 'item/commandExecution/requestApproval',
                params: {
                  threadId: state.session,
                  turnId: turn,
                  itemId: 'fixture',
                  command: 'original-fixture inspect',
                  cwd: s.root,
                  reason: 'Protocol-only approval request; no command runs',
                },
              });
              return;
            }
            await answer(ws, request, turn, stage);
          }
        })().catch((error) => {
          state.error = error;
          ws.terminate();
        }),
    );
  });
  const mask = process.umask(0o077);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
  } finally {
    process.umask(mask);
  }
  await chmod(socket, 0o600);
  const endpoint = await socketIdentity(socket);
  async function openOwner() {
    const turns = await reviewHostTurns(s.root, socket, Boolean(options.freshSession));
    const owner = { enabled: true, turns };
    const connection = { turns: () => owner.turns, enabled: () => owner.enabled };
    owner.delegations = investigationDelegations(s.root, connection);
    owner.inquiries = requirementInquiries(s.root, connection, owner.delegations);
    owner.stop = async () => {
      await owner.inquiries.stop();
      await owner.delegations.stop();
      await owner.turns.stop();
    };
    owners.push(owner);
    return owner;
  }
  async function prepare(owner, additions = {}) {
    if (options.freshSession && !owner.createdSession) {
      owner.createdSession = await owner.turns.createSession('change', {
        id: randomUUID(),
        expectedDigest: (await hostDirectory(s.root, 'change')).digest,
      });
      if (owner.createdSession.state !== 'created')
        throw new Error('Fixture fresh session was not created');
    }
    const preview = await owner.turns.prepare('change', {
      session: state.session,
      locale: 'en',
      purpose: 'requirement',
      instruction: 'Preserve the original fixture constraints.',
      ...additions,
    });
    return {
      preview,
      input: {
        version: 1,
        kind: 'clinx-requirement-inquiry',
        id: randomUUID(),
        expectedPreview: preview.input,
      },
    };
  }
  async function openReview({ locale = 'en', allowHostCreate = false } = {}) {
    const review = await startReview(s.root, undefined, {
      allowHostTurns: true,
      codexSocket: socket,
      locale,
      allowHostCreate,
    });
    owners.push(review);
    return review;
  }
  async function terminal(owner, id) {
    return waitFor(async () => {
      if (state.error) throw state.error;
      const view = await owner.inquiries.inspect('change', id);
      return ['completed', 'stopped', 'unknown', 'failed'].includes(view.state) ? view : null;
    });
  }
  t.after(async () => {
    for (const owner of owners) await owner.stop();
    for (const ws of clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
    for (const cleanup of cleanups) await cleanup();
  });
  return {
    ...s,
    questions,
    business,
    citation,
    state,
    calls,
    endpoint,
    session: state.session,
    openOwner,
    openReview,
    prepare,
    terminal,
    requestPath: (id) => join(s.root, '.clinx/requirement-inquiries/change', id, 'request.json'),
  };
}
