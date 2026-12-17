import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chmod, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bin, fixture, contract, json, put } from './helpers.mjs';
import { sha256 } from '../dist/files.js';
import { saveCandidate } from '../dist/experience-candidates.js';
import { startTeamServer } from '../dist/team-server.js';
import {
  addTeamFeedback,
  addTeamMember,
  createTeamRequirement,
  getTeamEvent,
  getTeamRequirement,
  initTeamStore,
} from '../dist/team-store.js';

// The parent process serves real HTTP requests while each CLI runs asynchronously.
async function cli(root, ...args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, '--json', '--root', root, ...args], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '';
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('The team CLI fixture exceeded its 20 second timeout'));
    }, 20000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('close', (status, signal) => {
      clearTimeout(timeout);
      try {
        resolve({
          status,
          signal,
          stdout,
          stderr,
          data: stdout ? JSON.parse(stdout) : null,
          error: stderr ? JSON.parse(stderr) : null,
        });
      } catch (error) {
        reject(new Error('The team CLI did not return structured JSON', { cause: error }));
      }
    });
  });
}

function success(result) {
  assert.equal(result.status, 0, JSON.stringify(result.error));
  assert.equal(result.signal, null);
  assert.equal(result.stderr, '');
  assert.ok(result.data);
  return result.data;
}

async function tree(directory, prefix = '') {
  const rows = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return rows;
    throw error;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      rows.push([name, 'directory']);
      rows.push(...(await tree(path, name + '/')));
    } else {
      rows.push([name, sha256(await readFile(path))]);
    }
  }
  return rows;
}

async function retainedText(directory) {
  let text = '';
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    text += entry.isDirectory() ? await retainedText(path) : await readFile(path, 'utf8');
  }
  return text;
}

async function relayTo(upstream) {
  const controls = { dropPost: false, hideReceipts: false };
  const calls = [];
  const server = createServer(async (incoming, outgoing) => {
    const path = incoming.url ?? '/';
    calls.push({ method: incoming.method, path });
    try {
      if (controls.hideReceipts && path.includes('/requests/')) {
        outgoing.writeHead(404, { 'Content-Type': 'application/json' });
        outgoing.end(
          JSON.stringify({
            error: { code: 'not_found', message: 'No receipt observed in this fixture response' },
          }),
        );
        return;
      }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk));
      const body = Buffer.concat(chunks);
      const remote = await fetch(upstream + path, {
        method: incoming.method,
        headers: {
          Authorization: incoming.headers.authorization,
          Origin: upstream,
          ...(body.length ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body.length ? { body } : {}),
        redirect: 'error',
      });
      const text = await remote.text();
      if (incoming.method === 'POST' && controls.dropPost) {
        controls.dropPost = false;
        outgoing.destroy();
        return;
      }
      outgoing.writeHead(remote.status, { 'Content-Type': 'application/json' });
      outgoing.end(text);
    } catch {
      outgoing.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: 'http://127.0.0.1:' + server.address().port,
    controls,
    calls,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function setup(t) {
  const root = await realpath(
    await fixture((config) => {
      config.checks[0].command = [
        process.execPath,
        '-e',
        "require('node:fs').writeFileSync('team-cli-must-not-run', 'unexpected execution')",
      ];
    }),
  );
  const store = await mkdtemp(join(tmpdir(), 'clinx-team-cli-store-'));
  const privateFiles = await mkdtemp(join(tmpdir(), 'clinx-team-cli-inputs-'));
  let server, relay;
  t.after(async () => {
    if (relay) await relay.close();
    if (server) await server.close();
    await Promise.all(
      [root, store, privateFiles].map((path) => rm(path, { recursive: true, force: true })),
    );
  });
  await json(join(root, 'clinx/tasks/other/contract.json'), {
    ...contract(),
    id: 'other',
    title: 'Other independent fixture task',
  });
  await initTeamStore(store, { name: 'Synthetic command line team' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Fixture author',
    role: 'contributor',
  });
  const reviewer = await addTeamMember(store, {
    id: 'reviewer',
    name: 'Fixture reviewer',
    role: 'reviewer',
  });
  const credentialFile = join(privateFiles, 'author credential.json');
  await json(credentialFile, author);
  await chmod(credentialFile, 0o600);
  for (const id of ['shared-change', 'shared-other']) {
    await createTeamRequirement(store, author.credential, {
      requestId: randomUUID(),
      requirement: {
        id,
        title: 'Shared fixture ' + id,
        outcome: 'Inspect an exact proposed result.',
        acceptance: ['A member can report a problem against the selected result.'],
      },
    });
  }
  server = await startTeamServer(store);
  relay = await relayTo(server.origin);
  const run = async (...args) => {
    const result = await cli(root, ...args);
    for (const credential of [author.credential, reviewer.credential]) {
      assert.ok(!result.stdout.includes(credential), 'CLI stdout disclosed a credential');
      assert.ok(!result.stderr.includes(credential), 'CLI stderr disclosed a credential');
    }
    return result;
  };
  const writeInput = async (name, value) => {
    const path = join(privateFiles, name + '.json');
    await json(path, value);
    return path;
  };
  return { root, store, privateFiles, author, reviewer, credentialFile, relay, run, writeInput };
}

async function apply(local, sub, input, name = sub) {
  const file = await local.writeInput(name, input);
  const prepared = success(await local.run('team', sub, '--file', file));
  assert.match(prepared.digest, /^[a-f0-9]{64}$/);
  assert.equal(prepared.executed, false);
  const result = success(
    await local.run('team', sub, '--file', file, '--apply', '--digest', prepared.digest),
  );
  return { file, prepared, result };
}

async function connect(local) {
  const input = {
    id: randomUUID(),
    name: 'Explicit CLI connection',
    origin: local.relay.origin,
    credentialFile: local.credentialFile,
    allowLoopback: true,
  };
  return { id: input.id, input, ...(await apply(local, 'connect', input, 'reviewed connection')) };
}

async function candidate(local) {
  const id = randomUUID();
  const directory = '.clinx/inbox/' + id;
  await json(join(local.root, directory, 'build.json'), {
    fixture: 'external-builder-declaration',
    execution: 'not-observed',
  });
  await put(join(local.root, directory, 'app.js'), 'export const fixture = "cli-candidate";');
  const sourceDigest = sha256(await readFile(join(local.root, 'src/input.txt')));
  const saved = await saveCandidate(local.root, 'change', {
    version: 1,
    id,
    title: 'Synthetic CLI candidate',
    producer: {
      kind: 'external',
      identity: 'cli-test-builder',
      description: 'Fixture declaration without a native execution claim',
    },
    components: [
      {
        id: 'web',
        title: 'Fixture page',
        build: {
          identity: 'fixture-' + id,
          inputs: [
            {
              source: 'main',
              scope: 'Explicit fixture source',
              files: [{ path: 'src/input.txt', sha256: sourceDigest }],
            },
          ],
          configuration: [],
          records: ['build'],
        },
        artifacts: ['page'],
        dependsOn: [],
      },
    ],
    artifacts: [{ id: 'page', kind: 'local', original: 'module' }],
    entries: [],
    originals: [
      { id: 'build', path: directory + '/build.json', description: 'Build declaration' },
      { id: 'module', path: directory + '/app.js', description: 'Artifact bytes' },
    ],
    limitations: ['No runtime behavior or business acceptance is asserted.'],
  });
  return { id: saved.id, digest: saved.digest, component: 'web' };
}

async function remoteFeedback(local, selection) {
  const current = await getTeamRequirement(local.store, local.reviewer.credential, 'shared-change');
  const requestId = randomUUID();
  await addTeamFeedback(local.store, local.reviewer.credential, 'shared-change', {
    requestId,
    expectedRevision: current.requirement.revision,
    feedback: {
      requirementRevision: current.requirement.contentRevision,
      text: 'Explain how to retry the fixture result.',
      ...(selection ? { candidate: selection } : {}),
    },
  });
  return getTeamEvent(local.store, local.reviewer.credential, 'shared-change', requestId);
}

async function noExecution(local) {
  await assert.rejects(stat(join(local.root, 'team-cli-must-not-run')), { code: 'ENOENT' });
  await assert.rejects(stat(join(local.root, '.clinx/runs')), { code: 'ENOENT' });
  const records = await retainedText(local.root);
  assert.ok(!records.includes(local.author.credential));
  assert.ok(!records.includes(local.reviewer.credential));
}

const posts = (local) => local.relay.calls.filter((entry) => entry.method === 'POST').length;

test('all eleven team CLI commands complete the explicit connection, publication and feedback flow', async (t) => {
  const local = await setup(t);
  const connection = await connect(local);
  assert.equal(connection.result.state, 'saved');
  assert.equal(connection.result.record.target.memberId, 'author');
  const callsBeforeLocalList = local.relay.calls.length;
  const connections = success(await local.run('team', 'connections'));
  assert.deepEqual(
    connections.records.map((item) => item.id),
    [connection.id],
  );
  assert.equal(local.relay.calls.length, callsBeforeLocalList);

  const work = success(await local.run('team', 'work', connection.id, '--limit', '1'));
  assert.equal(work.records.length, 1);
  assert.ok(work.nextCursor);
  const next = success(
    await local.run('team', 'work', connection.id, '--limit', '1', '--after', work.nextCursor),
  );
  assert.deepEqual([work.records[0].requirement.id, next.records[0].requirement.id].sort(), [
    'shared-change',
    'shared-other',
  ]);
  assert.equal(next.nextCursor, null);

  const linkInput = {
    id: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared-change',
    taskId: 'change',
    mode: 'existing',
  };
  const linked = await apply(local, 'link', linkInput);
  assert.equal(linked.result.state, 'saved');
  const taskBytes = await readFile(join(local.root, 'clinx/tasks/change/contract.json'), 'utf8');
  const links = success(await local.run('team', 'links', 'change'));
  assert.deepEqual(
    links.records.map((item) => item.id),
    [linkInput.id],
  );
  assert.equal(success(await local.run('team', 'links', 'other')).records.length, 0);
  assert.equal(success(await local.run('team', 'links')).records.length, 1);
  assert.equal(
    await readFile(join(local.root, 'clinx/tasks/change/contract.json'), 'utf8'),
    taskBytes,
  );

  const selected = await candidate(local);
  const publicationInput = {
    requestId: randomUUID(),
    linkId: linkInput.id,
    candidate: selected,
    url: 'https://artifact.invalid/cli/' + selected.id,
  };
  const publication = await apply(local, 'candidate', publicationInput);
  assert.equal(publication.result.state, 'confirmed');
  assert.equal(publication.result.acceptance, 'not-assessed');
  const published = success(
    await local.run('team', 'candidate-status', publicationInput.requestId),
  );
  assert.deepEqual(published.context.localCandidate, selected);
  assert.equal(published.candidate.trust, 'member-supplied-reference');
  assert.equal(published.urlReference.access, 'not-checked');
  const event = await remoteFeedback(local, {
    id: published.candidate.id,
    digest: published.candidate.digest,
  });
  const beforeAdoptionPosts = posts(local);
  const adoptionInput = {
    id: randomUUID(),
    linkId: linkInput.id,
    event: { id: event.event.id, digest: event.digest },
    locale: 'en',
  };
  const adoption = await apply(local, 'adopt-feedback', adoptionInput);
  assert.equal(adoption.result.state, 'saved');
  assert.equal(posts(local), beforeAdoptionPosts);
  const adopted = success(await local.run('team', 'feedback-status', adoptionInput.id));
  assert.equal(adopted.feedback.report.teamSource.actor.id, 'reviewer');
  assert.deepEqual(adopted.feedback.report.teamSource.event, adoptionInput.event);
  assert.deepEqual(adopted.feedback.report.resultContext.origin, {
    kind: 'candidate',
    ...selected,
  });
  assert.equal(adopted.nextAction.kind, 'feedback-handoff');
  assert.equal(adopted.executed, false);
  assert.deepEqual(adopted.selection, adoption.result.selection);

  const claimInput = {
    requestId: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared-change',
    operation: 'responsibility',
    data: { action: 'claim', reason: 'I explicitly accept delivery responsibility.' },
  };
  const action = await apply(local, 'act', claimInput);
  assert.equal(action.result.state, 'confirmed');
  const actionStatus = success(await local.run('team', 'action-status', claimInput.requestId));
  assert.deepEqual(actionStatus.receipt, action.result.receipt);
  assert.equal(actionStatus.acceptance, 'not-assessed');
  const handling = await apply(
    local,
    'act',
    {
      requestId: randomUUID(),
      connectionId: connection.id,
      requirementId: 'shared-change',
      operation: 'feedback-handling',
      data: {
        feedback: adoptionInput.event,
        state: 'working',
        summary: 'Explicit member statement; no execution or accepted fix is claimed.',
      },
    },
    'feedback handling',
  );
  assert.equal(handling.result.state, 'confirmed');
  const final = await getTeamRequirement(local.store, local.author.credential, 'shared-change');
  assert.ok(
    final.events.items.every(
      (item) => !(item.kind === 'decision' && item.data.verdict === 'accepted'),
    ),
  );
  await noExecution(local);
});

test('team CLI returns unknown 2 for lost responses, recovers only the original receipt, and returns rejected 1', async (t) => {
  const local = await setup(t);
  const connection = await connect(local);
  const input = {
    requestId: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared-change',
    operation: 'responsibility',
    data: { action: 'claim', reason: 'A real claim with an intentionally lost HTTP response.' },
  };
  const file = await local.writeInput('lost action', input);
  const prepared = success(await local.run('team', 'act', '--file', file));
  const args = ['team', 'act', '--file', file, '--apply', '--digest', prepared.digest];
  const beforePosts = posts(local);
  local.relay.controls.dropPost = true;
  local.relay.controls.hideReceipts = true;
  const initial = await local.run(...args);
  assert.equal(initial.status, 2);
  assert.equal(initial.data.state, 'unknown');
  assert.equal(initial.data.receipt, null);
  assert.equal(initial.data.acceptance, 'not-assessed');
  assert.equal(posts(local), beforePosts + 1);
  const requestPath = join(local.root, '.clinx/team-requests', input.requestId, 'request.json');
  const original = await readFile(requestPath, 'utf8');
  const recoveryStart = local.relay.calls.length;
  const unknown = await local.run('team', 'action-status', input.requestId);
  assert.equal(unknown.status, 2);
  assert.equal(unknown.data.state, 'unknown');
  const repeated = await local.run(...args);
  assert.equal(repeated.status, 2);
  assert.equal(repeated.data.state, 'unknown');
  assert.equal(posts(local), beforePosts + 1);
  await remoteFeedback(local);
  local.relay.controls.hideReceipts = false;
  const confirmed = success(await local.run('team', 'action-status', input.requestId));
  assert.equal(confirmed.state, 'confirmed');
  assert.equal(confirmed.receipt.requestId, input.requestId);
  assert.equal(confirmed.receipt.inputDigest, initial.data.record.inputDigest);
  assert.deepEqual(confirmed.record, initial.data.record);
  assert.equal(success(await local.run(...args)).state, 'confirmed');
  assert.equal(posts(local), beforePosts + 1);
  assert.equal(await readFile(requestPath, 'utf8'), original);
  const receiptPath = '/api/team/requirements/shared-change/requests/' + input.requestId;
  assert.ok(
    local.relay.calls
      .slice(recoveryStart)
      .every(
        (entry) => entry.method === 'GET' && ['/api/team/me', receiptPath].includes(entry.path),
      ),
  );

  // This member may review, but cannot receive delivery responsibility.
  const rejectedInput = {
    requestId: randomUUID(),
    connectionId: connection.id,
    requirementId: 'shared-change',
    operation: 'responsibility',
    data: {
      action: 'offer',
      toMemberId: 'reviewer',
      reason: 'An intentionally ineligible handoff.',
    },
  };
  const rejectedFile = await local.writeInput('rejected action', rejectedInput);
  const rejectedPreview = success(await local.run('team', 'act', '--file', rejectedFile));
  const rejected = await local.run(
    'team',
    'act',
    '--file',
    rejectedFile,
    '--apply',
    '--digest',
    rejectedPreview.digest,
  );
  assert.equal(rejected.status, 1);
  assert.equal(rejected.data.state, 'rejected');
  assert.equal(rejected.data.receipt, null);
  const rejectedPosts = posts(local);
  const rejectedStatus = await local.run('team', 'action-status', rejectedInput.requestId);
  assert.equal(rejectedStatus.status, 1);
  assert.equal(rejectedStatus.data.state, 'rejected');
  assert.equal(posts(local), rejectedPosts);
  await noExecution(local);
});

test('team CLI rejects invalid flags, missing reviewed digests and changed previews without writes', async (t) => {
  const local = await setup(t);
  const connectionInput = {
    id: randomUUID(),
    name: 'Unapplied connection',
    origin: local.relay.origin,
    credentialFile: local.credentialFile,
    allowLoopback: true,
  };
  const file = await local.writeInput('unapplied connection', connectionInput);
  const before = await tree(local.root);
  const remoteBefore = await tree(local.store);
  const cases = [
    ['team', 'connect', '--file', file, '--digest', 'a'.repeat(64)],
    ['team', 'connect', '--file', file, '--apply'],
    ['team', 'connect', '--file', file, '--apply', '--digest', 'not-a-digest'],
    ['team', 'connect', '--file', file, '--run'],
    ['team', 'connections', '--apply'],
    ['team', 'work', connectionInput.id, '--digest', 'a'.repeat(64)],
    ['team', 'links', 'change', 'unexpected-task'],
    ['team', 'link', '--file', file, '--digest', 'a'.repeat(64)],
    ['team', 'candidate-status', randomUUID(), '--apply'],
    ['team', 'feedback-status', randomUUID(), '--file', file],
    ['team', 'action-status', randomUUID(), '--apply'],
    ['team', 'adopt-feedback', '--file', file, '--allow-feedback'],
  ];
  for (const args of cases) {
    const result = await local.run(...args);
    assert.equal(result.status, 3, args.join(' '));
    assert.equal(result.stdout, '');
    assert.ok(result.error?.error);
    assert.equal(local.relay.calls.length, 0, args.join(' ') + ' contacted the remote service');
  }
  const prepared = success(await local.run('team', 'connect', '--file', file));
  assert.notEqual(prepared.digest, '0'.repeat(64));
  const stale = await local.run(
    'team',
    'connect',
    '--file',
    file,
    '--apply',
    '--digest',
    '0'.repeat(64),
  );
  assert.equal(stale.status, 3);
  assert.match(stale.error.error, /changed since preview/i);
  assert.equal(posts(local), 0);
  assert.deepEqual(await tree(local.root), before);
  assert.deepEqual(await tree(local.store), remoteBefore);
  await noExecution(local);
});
