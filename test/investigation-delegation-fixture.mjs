import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { investigationFixture, archiveInvestigation } from './investigation-fixtures.mjs';
import { json, put } from './helpers.mjs';
import { canonical, sha256 } from '../dist/files.js';
import { taskHandoff } from '../dist/task-handoff.js';
import { socketIdentity } from '../dist/codex-socket.js';
import { readInvestigationArchive } from '../dist/investigation-archive.js';
import { startReview } from '../dist/review.js';

export async function waitFor(read) {
  for (let count = 0; count < 400; count++) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Delegation fixture did not reach the expected state');
}
export function barrier() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

// This fixture supplies native protocol messages, not model results. The source
// reader still opens real local files and publishes its actual captured bytes.
export async function delegationFixture(t, options = {}) {
  const cleanup = [];
  const s = await investigationFixture({ after: (fn) => cleanup.push(fn) });
  s.root = await realpath(s.root);
  const contractPath = join(s.root, 'clinx/tasks/change/contract.json');
  const task = JSON.parse(await readFile(contractPath, 'utf8'));
  task.mode = 'design';
  await json(contractPath, task);
  await put(join(s.root, 'src/version.json'), ' {"version":"2.4.1"}\n');
  await put(
    join(s.root, 'src/interface.txt'),
    'confirmation accepts requestId and returns status\n',
  );
  await put(
    join(s.root, 'src/business-dependent.txt'),
    'this source must await its business decision\n',
  );
  if (options.secondCycleNovel)
    await put(
      join(s.root, 'src/second-cycle.txt'),
      'An independently captured second-cycle source\n',
    );
  if (options.prepareFixture) await options.prepareFixture(s);
  if (options.contractCitation)
    s.citation = {
      path: 'clinx/tasks/change/contract.json',
      sha256: sha256(await readFile(contractPath)),
    };
  s.investigation = await taskHandoff(s.root, 'change', {
    purpose: 'investigate',
    investigation: s.prepared.selection,
  });
  s.report = {
    ...s.report,
    basisDigest: s.investigation.digest,
    findings: s.report.findings.map((finding) =>
      finding.questionIndex < 2
        ? {
            ...finding,
            classification: 'follow-up',
            ...(options.contractCitation ? { citations: [s.citation] } : {}),
          }
        : options.contractCitation
          ? { ...finding, citations: [s.citation] }
          : finding,
    ),
  };
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cxdi-'))),
    socket = join(directory, 's');
  const server = createServer(),
    wss = new WebSocketServer({ server }),
    clients = new Set(),
    calls = [],
    owners = [];
  const state = { starts: 0, reads: 0, session: null, current: null, error: null };
  const send = (ws, value) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(value));
  };
  async function activeRequest() {
    const parent = join(s.root, '.clinx/browser-host-operations/change');
    const candidates = [];
    for (const id of await readdir(parent)) {
      const dir = join(parent, id);
      let request;
      try {
        request = JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'));
      } catch {
        continue;
      }
      try {
        await readFile(join(dir, 'result.json'));
      } catch (e) {
        if (e.code === 'ENOENT') candidates.push(request);
        else throw e;
      }
    }
    if (candidates.length !== 1)
      throw new Error('Fixture requires exactly one reserved native request');
    return candidates[0];
  }
  async function answer(ws, request, turn) {
    if (options.beforeFinal) await options.beforeFinal({ s, state, request, turn });
    let result;
    if (!request.input.purpose) {
      const match = /Use these exact identity fields: (\{[^\n]+\})/.exec(request.input.instruction);
      if (!match) throw new Error('Fixture planner did not receive exact identity fields');
      const identity = JSON.parse(match[1]);
      const step = (id, index, path, requiresDecisions = []) => ({
        id,
        questionIndices: [index],
        read: { capability: 'local-file', source: 'main', path },
        requiresDecisions,
        basis: [s.citation],
        reason: 'Read an original declared local source',
        expectedEvidence: 'Literal source bytes',
        stopWhen: 'One bounded source file is captured',
      });
      result = {
        version: 1,
        kind: 'clinx-investigation-read-plan',
        ...identity,
        steps: options.empty
          ? []
          : options.secondCycleNovel && state.starts === 3
            ? [step('second-cycle', 1, 'src/second-cycle.txt')]
            : [
                ...(options.businessDependent
                  ? [
                      step(
                        'needs-choice',
                        0,
                        'src/business-dependent.txt',
                        options.requiresDecisions ?? [2],
                      ),
                    ]
                  : []),
                step('version', 0, 'src/version.json'),
                step('interface', 1, 'src/interface.txt'),
              ],
      };
    } else {
      const version = {
          source: 'main',
          path: 'src/version.json',
          sha256: sha256(await readFile(join(s.root, 'src/version.json'))),
        },
        api = {
          source: 'main',
          path: 'src/interface.txt',
          sha256: sha256(await readFile(join(s.root, 'src/interface.txt'))),
        };
      const independent = request.input.instruction.includes(
        'This report must make already captured independent evidence readable',
      );
      result = {
        ...s.report,
        basisDigest: request.input.expectedDigest,
        summary: 'The fixture report retains a business question alongside two captured sources',
        findings: s.report.findings.map((finding) =>
          finding.questionIndex === 0
            ? {
                ...finding,
                classification: independent ? 'follow-up' : 'fact',
                answer: independent
                  ? 'The declared version is 2.4.1; the original dependent branch remains unread pending its business answer.'
                  : 'The declared version is 2.4.1.',
                citations: [version],
              }
            : finding.questionIndex === 1
              ? {
                  ...finding,
                  classification: 'fact',
                  answer: 'The interface names requestId and status.',
                  citations: [api],
                }
              : finding,
        ),
      };
    }
    if (options.transformResult)
      result = await options.transformResult({ result, request, state, s });
    const fence = request.input.purpose ? 'clinx-investigation' : 'clinx-investigation-read-plan';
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
      params: { threadId: state.session, turn: { id: turn, status: 'completed' } },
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
          if (message.method === 'thread/read') {
            state.reads++;
            if (options.onRead) await options.onRead({ state, message });
            send(ws, { id: message.id, result: { thread } });
          }
          if (message.method === 'thread/resume')
            send(ws, {
              id: message.id,
              result: {
                thread,
                cwd: s.root,
                model: 'delegation-original-fixture',
                modelProvider: 'fixture',
                approvalPolicy: 'on-request',
                approvalsReviewer: 'user',
                sandbox: { type: options.writable ? 'workspaceWrite' : 'readOnly' },
              },
            });
          if (message.method === 'turn/start') {
            state.starts++;
            state.current = ws;
            const request = await activeRequest(),
              turn = 'delegation-turn-' + state.starts;
            if (
              options.lost ||
              (options.lostStage === 'analysis' && request.input.purpose === 'investigate')
            ) {
              ws.terminate();
              return;
            }
            send(ws, { id: message.id, result: { turn: { id: turn, status: 'inProgress' } } });
            if (options.pending) {
              send(ws, {
                id: 'delegation-approval',
                method: 'item/commandExecution/requestApproval',
                params: {
                  threadId: state.session,
                  turnId: turn,
                  itemId: 'fixture',
                  command: 'original-fixture inspect',
                  cwd: s.root,
                  reason: 'An isolated pending request; no command is executed',
                },
              });
              return;
            }
            await answer(ws, request, turn);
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
  const endpoint = await socketIdentity(socket),
    original = await archiveInvestigation(s),
    requestPath = join(original.directory, 'request.json'),
    request = JSON.parse(await readFile(requestPath, 'utf8'));
  request.socket = endpoint;
  request.cwd = s.root;
  state.session = request.input.session;
  const requestDigest = sha256(canonical(request));
  await json(requestPath, request);
  const out = JSON.parse(await readFile(join(original.directory, 'output.json'), 'utf8'));
  out.requestDigest = requestDigest;
  const outBytes = JSON.stringify(out) + '\n';
  await put(join(original.directory, 'output.json'), outBytes);
  const terminal = JSON.parse(await readFile(join(original.directory, 'result.json'), 'utf8'));
  terminal.requestDigest = requestDigest;
  terminal.outputDigest = sha256(outBytes);
  await json(join(original.directory, 'result.json'), terminal);
  const origin = await readInvestigationArchive(s.root, 'change', original.operation);
  const openReview = async () => {
    const review = await startReview(s.root, undefined, {
      allowHostTurns: true,
      allowTaskWrites: Boolean(options.businessDependent),
      codexSocket: socket,
    });
    owners.push(review);
    return review;
  };
  t.after(async () => {
    for (const owner of owners) await owner.stop();
    for (const ws of clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
    for (const fn of cleanup) await fn();
  });
  return { ...s, state, calls, origin, openReview, endpoint, delegationId: randomUUID() };
}

export async function call(review, path, value) {
  const response = await fetch(review.origin + '/tasks/change' + path, {
    method: value === undefined ? 'GET' : 'POST',
    headers: {
      Authorization:
        'Bearer ' + new URLSearchParams(new URL(review.url).hash.slice(1)).get('token'),
      Origin: review.origin,
      'Content-Type': 'application/json',
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  });
  return { status: response.status, data: await response.json() };
}
