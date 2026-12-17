import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { createProductResource, readProductResourceDetail } from '../dist/product-catalog.js';
import { projectCatalogSkill } from '../dist/product-resource-adapters.js';
import { observeResourceSkillDiscovery } from '../dist/host-skill-discovery.js';
import { socketIdentity } from '../dist/codex-socket.js';
import { productMaterialRoute } from '../dist/product-material-routes.js';

async function fixture(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'cx-skill-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'workspace');
  await mkdir(root);
  const { resource } = await createProductResource(root, {
    requestId: randomUUID(),
    resource: {
      name: 'Bounded review',
      type: 'skill',
      skillName: 'bounded-review',
      description: 'Review a local fixture.',
      content: 'Read [guide](references/guide.md).',
      skillFiles: [
        { path: 'references/guide.md', dataBase64: Buffer.from('# Guide\n').toString('base64') },
      ],
    },
  });
  const detail = await readProductResourceDetail(root, resource.id);
  const selected = {
    connectionId: null,
    resourceId: resource.id,
    revision: resource.revision,
    digest: detail.digest,
  };
  const preview = await projectCatalogSkill(root, selected);
  await projectCatalogSkill(root, { ...selected, previewDigest: preview.previewDigest }, true);
  const path = join(root, '.agents/skills/bounded-review/SKILL.md');
  const attachment = join(root, '.agents/skills/bounded-review/references/guide.md');
  const match = {
    name: 'bounded-review',
    path,
    scope: 'repo',
    enabled: true,
    description: 'private native description',
  };
  const socket = join(dir, 's');
  const server = createServer();
  const wss = new WebSocketServer({ server });
  t.after(async () => {
    for (const client of wss.clients) client.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  });
  const calls = [];
  let reply = () => ({ data: [{ cwd: root, skills: [match], errors: [] }] });
  wss.on('connection', (ws) =>
    ws.on('message', async (bytes) => {
      const input = JSON.parse(bytes);
      calls.push(input);
      if (input.id === undefined) return;
      if (input.method === 'initialize') ws.send(JSON.stringify({ id: input.id, result: {} }));
      else if (input.method === 'skills/list')
        ws.send(JSON.stringify({ id: input.id, result: await reply() }));
      else ws.send(JSON.stringify({ id: input.id, error: { code: -32601 } }));
    }),
  );
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  await chmod(socket, 0o600);
  const identity = await socketIdentity(socket);
  const setReply = (fn) => {
    reply = fn;
  };
  const observe = () => observeResourceSkillDiscovery(root, match.name, identity);
  return { root, resource, detail, match, attachment, identity, calls, setReply, observe };
}
test('exact native repo metadata is bound to verified local bytes, not to session use', async (t) => {
  const f = await fixture(t);
  const actual = await f.observe();
  assert.equal(actual.state, 'discovered');
  assert.equal(actual.resourceId, f.resource.id);
  assert.equal(actual.resourceDigest, f.detail.digest);
  assert.equal(actual.entry, f.match.path);
  assert.equal(actual.executed, false);
  assert.equal(actual.sessionUse, 'not-checked');
  assert.deepEqual(
    f.calls.map((call) => call.method),
    ['initialize', 'initialized', 'skills/list'],
  );
  assert.deepEqual(f.calls[2].params, { cwds: [f.root], forceReload: true });
  assert.doesNotMatch(JSON.stringify(actual), /private native description/);
});
test('native disabled, missing, same-name collision, wrong scope, malformed and partial results never become discovery success', async (t) => {
  const f = await fixture(t);
  const page = (skills, errors = [], cwd = f.root) => ({ data: [{ cwd, skills, errors }] });
  for (const [reply, state] of [
    [page([{ ...f.match, enabled: false }]), 'disabled'],
    [page([]), 'not-found'],
    [
      page([f.match, { ...f.match, path: '/unrelated/private/SKILL.md', scope: 'user' }]),
      'ambiguous',
    ],
    [page([{ ...f.match, scope: 'user' }]), 'ambiguous'],
    [page([f.match, { ...f.match, name: 'different-name' }]), 'ambiguous'],
    [
      page([f.match], [{ message: 'private native failure', path: '/unrelated/private/path' }]),
      'unknown',
    ],
    [page([f.match], [], '/wrong/workspace'), 'unknown'],
    [page([{ ...f.match, enabled: 'yes' }]), 'unknown'],
    [
      {
        data: [
          { cwd: f.root, skills: [f.match], errors: [] },
          { cwd: '/wrong', skills: [], errors: [] },
        ],
      },
      'unknown',
    ],
  ]) {
    f.setReply(() => reply);
    const observed = await f.observe();
    assert.equal(observed.state, state);
    assert.doesNotMatch(JSON.stringify(observed), /unrelated\/private|private native failure/);
  }
});
test('missing or modified local bytes refuse native lookup; concurrent drift withdraws success', async (t) => {
  const f = await fixture(t);
  const original = await readFile(f.attachment);
  await unlink(f.attachment);
  await assert.rejects(f.observe(), /missing/);
  assert.equal(f.calls.length, 0);
  await writeFile(f.attachment, original);
  f.setReply(async () => {
    await writeFile(f.attachment, 'locally changed');
    return { data: [{ cwd: f.root, skills: [f.match], errors: [] }] };
  });
  const observed = await f.observe();
  assert.equal(observed.state, 'unknown');
  assert.match(observed.issue, /no longer verified/);
  assert.equal(await readFile(f.attachment, 'utf8'), 'locally changed');
});
test('local HTTP discovery requires the authorized server-side endpoint; never accepts a client-supplied socket', async (t) => {
  const f = await fixture(t);
  const request = {
    root: f.root,
    method: 'POST',
    pathname: '/api/product/materials/skill-projection/discover',
    searchParams: new URLSearchParams(),
    body: { name: f.match.name },
  };
  assert.equal((await productMaterialRoute(request, {})).status, 403);
  assert.equal(f.calls.length, 0);
  const result = await productMaterialRoute(request, {}, () => f.identity);
  assert.equal(result.status, 200);
  assert.equal(result.body.state, 'discovered');
  const bad = await productMaterialRoute(
    { ...request, body: { name: f.match.name, socket: '/other/socket' } },
    {},
    () => f.identity,
  );
  assert.equal(bad.status, 400);
  let reads = 0;
  const changed = await productMaterialRoute(request, {}, () =>
    ++reads === 1 ? f.identity : undefined,
  );
  assert.equal(changed.status, 409);
});
