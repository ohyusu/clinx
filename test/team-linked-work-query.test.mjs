import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, realpath, writeFile, mkdir, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './helpers.mjs';
import {
  initTeamStore,
  addTeamMember,
  createTeamRequirement,
  changeTeamResponsibility,
  revokeTeamMember,
} from '../dist/team-store.js';
import { startTeamServer } from '../dist/team-server.js';
import { previewTeamConnection, saveTeamConnection } from '../dist/team-client.js';
import { previewTeamLink, saveTeamLink } from '../dist/team-links.js';
import { reviewTeamRequest } from '../dist/review-team.js';
import { createProductProject, updateProductProject } from '../dist/product-catalog.js';

async function setup(t) {
  const root = await realpath(await fixture());
  const store = await mkdtemp(join(tmpdir(), 'clinx-linked-query-'));
  const workspace = await initTeamStore(store, { name: 'Synthetic linked-work workspace' });
  const author = await addTeamMember(store, {
    id: 'author',
    name: 'Fixture owner',
    role: 'maintainer',
  });
  const other = await addTeamMember(store, {
    id: 'other',
    name: 'Fixture collaborator',
    role: 'contributor',
  });
  const server = await startTeamServer(store);
  const calls = [];
  const controls = { failure: null };
  const relay = createServer(async (incoming, outgoing) => {
    const path = incoming.url ?? '/';
    calls.push({ method: incoming.method, path });
    try {
      if (path.split('?')[0].endsWith('/work') && controls.failure) {
        if (controls.failure === 'zero-progress') {
          outgoing.writeHead(200, { 'Content-Type': 'application/json' });
          outgoing.end(
            JSON.stringify({
              items: [],
              nextCursor: randomUUID(),
              coverage: { scanned: 0, complete: false },
            }),
          );
        } else if (controls.failure === 'invalid-json') {
          outgoing.writeHead(200, { 'Content-Type': 'application/json' });
          outgoing.end('{');
        } else if (controls.failure === 'invalid-record') {
          outgoing.writeHead(200, { 'Content-Type': 'application/json' });
          outgoing.end(JSON.stringify({ requirement: { id: 'different' } }));
        } else {
          outgoing.writeHead(controls.failure, { 'Content-Type': 'application/json' });
          outgoing.end(
            JSON.stringify({ error: { code: 'unavailable', message: 'Synthetic read failure' } }),
          );
        }
        return;
      }
      const response = await fetch(server.origin + path, {
        method: incoming.method,
        headers: { Authorization: incoming.headers.authorization, Origin: server.origin },
      });
      outgoing.writeHead(response.status, { 'Content-Type': 'application/json' });
      outgoing.end(await response.text());
    } catch {
      outgoing.destroy();
    }
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const origin = 'http://127.0.0.1:' + relay.address().port;
  t.after(async () => {
    relay.closeAllConnections();
    await new Promise((resolve) => relay.close(resolve));
    await server.close();
    await Promise.all([root, store].map((path) => rm(path, { recursive: true, force: true })));
  });
  const connect = async (member) => {
    const credentialFile = join(root, member.member.id + '.credential');
    await writeFile(credentialFile, member.credential, { mode: 0o600 });
    const input = {
      id: randomUUID(),
      name: 'Fixture connection',
      origin,
      credentialFile,
      allowLoopback: true,
    };
    const preview = await previewTeamConnection(root, input);
    return (await saveTeamConnection(root, preview.input, preview.digest)).record;
  };
  return {
    root,
    store,
    workspace,
    author,
    other,
    server,
    calls,
    controls,
    connect,
    connection: await connect(author),
  };
}
async function create(s, id, target = false) {
  await createTeamRequirement(s.store, s.author.credential, {
    requestId: randomUUID(),
    requirement: {
      id,
      title: target ? 'GREEN checkout target' : 'Synthetic linked item ' + id,
      outcome: 'Keep the selected fixture requirement available.',
      acceptance: ['Read the exact original record.'],
    },
  });
}
async function link(s, requirementId) {
  const input = {
    id: randomUUID(),
    connectionId: s.connection.id,
    requirementId,
    taskId: 'change',
    mode: 'existing',
  };
  const preview = await previewTeamLink(s.root, input);
  return (await saveTeamLink(s.root, input, preview.digest)).record;
}
async function request(s, options = {}, connection = s.connection) {
  const pathname =
    '/api/team/work?' + new URLSearchParams({ connectionId: connection.id, ...options });
  return reviewTeamRequest({
    root: s.root,
    pathname,
    method: 'GET',
    options: {},
    readBody: async () => {
      assert.fail('A list request must not read a mutation body.');
    },
  });
}
function ok(reply) {
  assert.equal(reply.status, 200, JSON.stringify(reply.body));
  return reply.body;
}
const ids = (page) => page.records.map((record) => record.requirement.id);

test('local team discovery preserves query scope and exact saved associations', async (t) => {
  const s = await setup(t);
  for (let i = 0; i < 55; i++) await create(s, 'a-' + String(i).padStart(3, '0'));
  for (let i = 0; i < 51; i++) {
    const id = 'm-' + String(i).padStart(3, '0');
    await create(s, id);
    await link(s, id);
  }
  await create(s, 'z-target', true);
  await link(s, 'z-target');
  await changeTeamResponsibility(s.store, s.author.credential, 'z-target', {
    requestId: randomUUID(),
    expectedRevision: 1,
    responsibility: { action: 'claim', reason: 'Continue the fixture requirement.' },
  });
  let first;

  await t.test('the local adapter forwards server search and responsibility filters', async () => {
    const found = ok(await request(s, { q: 'GREEN checkout', view: 'mine' }));
    assert.deepEqual(ids(found), ['z-target']);
    assert.equal(found.identity.member.id, s.author.member.id);
    assert.equal(found.coverage.complete, true);
    const page = ok(await request(s, { limit: '1' }));
    assert.equal((await request(s, { q: 'changed', cursor: page.nextCursor })).status, 409);
  });

  await t.test(
    'linked search visits only associated IDs and preserves an empty nonfinal batch',
    async () => {
      s.calls.length = 0;
      first = ok(await request(s, { view: 'linked', q: 'GREEN checkout' }));
      assert.deepEqual(first.records, []);
      assert.deepEqual(first.coverage, { scanned: 50, complete: false });
      assert.ok(first.nextCursor);
      assert.equal(s.calls.filter((call) => call.path.endsWith('/work')).length, 50);
      assert.equal(
        s.calls.some((call) => call.path.startsWith('/api/team/work?')),
        false,
      );
      assert.equal(
        s.calls.some((call) => call.path.includes('/events')),
        false,
      );
      const last = ok(
        await request(s, {
          view: 'linked',
          q: 'checkout　ＧＲＥＥＮ',
          cursor: first.nextCursor,
        }),
      );
      assert.deepEqual(ids(last), ['z-target']);
      assert.equal(last.coverage.complete, true);
      assert.equal(last.nextCursor, null);
      assert.equal(last.records[0].responsibility.owner.id, s.author.member.id);
    },
  );

  await t.test(
    'linked cursors cannot cross query, connection or saved-link revisions',
    async () => {
      assert.equal(
        (await request(s, { view: 'linked', q: 'changed', cursor: first.nextCursor })).status,
        409,
      );
      const secondConnection = await s.connect(s.other);
      assert.equal(
        (
          await request(
            s,
            { view: 'linked', q: 'green checkout', cursor: first.nextCursor },
            secondConnection,
          )
        ).status,
        409,
      );
      await link(s, 'z-target');
      assert.equal(
        (await request(s, { view: 'linked', q: 'green checkout', cursor: first.nextCursor }))
          .status,
        409,
      );
      const deduplicated = ok(await request(s, { view: 'linked', q: 'z-target' }));
      const end = ok(
        await request(s, { view: 'linked', q: 'z-target', cursor: deduplicated.nextCursor }),
      );
      assert.deepEqual(ids(end), ['z-target']);
    },
  );

  await t.test(
    'linked project and unassigned queries use the authenticated team membership snapshot',
    async () => {
      const access = { mode: 'team', credential: s.author.credential, space: s.workspace.id };
      const project = (
        await createProductProject(
          s.store,
          {
            requestId: randomUUID(),
            project: { name: 'Linked project', workIds: ['a-000', 'm-050', 'z-target'] },
          },
          access,
        )
      ).project;
      const page = ok(await request(s, { view: 'linked', project: project.id, limit: '1' }));
      assert.deepEqual(ids(page), ['m-050']);
      assert.equal(page.coverage.scanned, 1);
      const end = ok(
        await request(s, {
          view: 'linked',
          project: project.id,
          limit: '1',
          cursor: page.nextCursor,
        }),
      );
      assert.deepEqual(ids(end), ['z-target']);
      assert.equal(end.nextCursor, null);
      const unassigned = ok(
        await request(s, { view: 'linked', project: 'unassigned', q: 'green checkout' }),
      );
      assert.deepEqual(unassigned.records, []);
      assert.equal(unassigned.coverage.complete, true);
      assert.equal((await request(s, { view: 'linked', project: randomUUID() })).status, 404);
      await updateProductProject(
        s.store,
        project.id,
        {
          requestId: randomUUID(),
          expectedRevision: project.revision,
          changes: { description: 'Changed project scope' },
        },
        access,
      );
      assert.equal(
        (await request(s, { view: 'linked', project: project.id, cursor: page.nextCursor })).status,
        409,
      );
    },
  );

  await t.test(
    'unreadable local associations are a failed query, never an empty complete set',
    async () => {
      const broken = join(s.root, '.clinx/team-links', randomUUID());
      await mkdir(broken, { mode: 0o700 });
      await writeFile(join(broken, 'request.json'), '{', { mode: 0o600 });
      try {
        const reply = await request(s, { view: 'linked' });
        assert.equal(reply.status, 503);
        assert.equal(reply.body.coverage, undefined);
      } finally {
        await rm(broken, { recursive: true, force: true });
      }
    },
  );

  await t.test(
    'missing, forbidden and malformed remote records or nonprogressing pages fail explicitly',
    async () => {
      for (const failure of [403, 404, 'invalid-record', 'invalid-json']) {
        s.controls.failure = failure;
        const reply = await request(s, { view: 'linked' });
        assert.equal(reply.status, typeof failure === 'number' ? failure : 502, String(failure));
        assert.equal(reply.body.coverage, undefined);
      }
      s.controls.failure = 'zero-progress';
      const reply = await request(s, { view: 'all' });
      assert.equal(reply.status, 502);
      assert.equal(reply.body.coverage, undefined);
      assert.equal(reply.body.records, undefined);
      s.controls.failure = null;
    },
  );

  await t.test(
    'each query rechecks membership and no discovery call starts execution',
    async () => {
      assert.equal(
        s.calls.some((call) => call.method !== 'GET'),
        false,
      );
      await assert.rejects(stat(join(s.root, '.clinx/runs')), { code: 'ENOENT' });
      await revokeTeamMember(s.store, s.author.member.id);
      assert.equal((await request(s, { view: 'linked' })).status, 401);
      assert.equal((await request(s, { view: 'mine' })).status, 401);
    },
  );
});
