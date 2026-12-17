import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { readFileSync, writeFileSync, statSync, symlinkSync, linkSync, unlinkSync } from 'node:fs';
import { artifactCommand } from '../dist/artifact-command.js';
import { TeamClient } from '../dist/remote.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { serve } from '../dist/server.js';
import { bytesHash, digest } from '../dist/identity.js';
import { candidateId } from '../dist/verify.js';
import { personal, temp, goal, content, request } from './helpers.mjs';

const project = 'reading',
  bin = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
const file = Buffer.from('<p>Pick the next stop</p>');
const candidate = {
  ...content('Book index'),
  components: [{ ...content().components[0], artifact: bytesHash(file) }],
};
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const write = (path, data) => writeFileSync(path, JSON.stringify(data));
async function setup(t, initial) {
  const { database: db } = await personal(t),
    cwd = temp(t);
  const admin = { mode: 'team', token: await initTeam(db, project, 'lead') };
  const grant = async (actor, role, epoch = 0) =>
    (await setMember(db, project, admin, actor, [role], epoch)).token;
  const maker = await grant('maker', 'contributor'),
    qa = await grant('qa', 'reviewer');
  const server = await serve({ db, team: true, artifacts: true, project });
  t.after(() => server.close());
  const { origin } = server;
  const api = new TeamClient(origin, project, maker),
    reviewer = new TeamClient(origin, project, qa);
  await api.apply(
    request('open', {
      expected: 0,
      goal: { ...goal, executor: 'maker', reviewer: 'qa', independent: true },
      ...(initial ? { content: initial } : {}),
    }),
  );
  const source = join(cwd, 'private-source.html'),
    manifest = join(cwd, 'private-manifest.json'),
    plan = join(cwd, 'private-review.json');
  writeFileSync(source, file);
  write(manifest, candidate);
  const options = ['w', '--component', 'app', '--file', source, '--format', 'html'];
  const preview = ['preview', ...options, '--delivery', manifest, '--plan', plan];
  const send = (hash, request = 'send') => [
    'send',
    'w',
    '--file',
    source,
    '--plan',
    plan,
    '--approve',
    hash,
    '--request',
    request,
  ];
  const run = (args, client = api, destination = origin) =>
    artifactCommand(client, args, destination);
  async function cli(args) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [bin, 'artifact', ...args, '--project', project, '--json'],
      {
        cwd,
        env: {
          PATH: process.env.PATH,
          HOME: cwd,
          CLINX_HOME: cwd,
          CLINX_TEAM_ORIGIN: origin,
          CLINX_TOKEN: maker,
        },
        timeout: 30000,
      },
    );
    return JSON.parse(stdout);
  }
  return {
    api,
    reviewer,
    maker,
    qa,
    grant,
    source,
    manifest,
    plan,
    options,
    preview,
    send,
    run,
    cli,
  };
}

test('an approved private plan creates the first delivery and a named file in one team event', async (t) => {
  const { api, reviewer, maker, qa, source, manifest, plan, preview, send, cli, run } =
    await setup(t);
  const start = Date.now();
  const p = await cli(preview);
  assert.equal((await api.result('w')).work.candidate, null);
  assert.equal(p.command.expected, 1);
  assert.equal(p.command.candidate, candidateId(candidate));
  assert.deepEqual(p.command.delivery, candidate);
  assert.equal(p.command.recipient, 'qa');
  assert.equal(p.command.recipientEpoch, 1);
  assert.ok(p.command.expiresAt >= start + 3600000 && p.command.expiresAt <= Date.now() + 3600000);
  assert.deepEqual(p.previous.shares, []);
  assert.deepEqual(read(plan), p);
  assert.equal(statSync(plan).mode & 0o777, 0o600);
  const raw = readFileSync(plan, 'utf8');
  for (const privateData of [
    source,
    manifest,
    plan,
    maker,
    qa,
    file.toString('base64'),
    'private-source.html',
    'private-manifest.json',
  ])
    assert.ok(!raw.includes(privateData));
  await assert.rejects(run(preview), { code: 'EXISTS' });
  assert.equal(readFileSync(plan, 'utf8'), raw);
  // The sender approved a snapshot. Do not consult a local manifest path supplied by a plan.
  unlinkSync(manifest);
  const receipt = await cli(send(p.digest));
  assert.equal(receipt.seq, 2);
  assert.equal(receipt.candidate, p.command.candidate);
  assert.deepEqual(await api.receipt('send'), receipt);
  const result = await reviewer.result('w');
  assert.deepEqual(result.content, candidate);
  assert.equal(result.accepted, false);
  assert.equal(result.passing, 0);
  assert.equal(result.artifacts.length, 1);
  assert.equal(result.artifacts[0].seq, 2);
  assert.equal(result.artifacts[0].expiresAt, p.command.expiresAt);
  assert.equal((await reviewer.artifact('w', 2)).content, file.toString('base64'));
  await assert.rejects(run(send(p.digest)), /clinx receipt send/);
  const history = await reviewer.history('w', 0);
  assert.equal(history.items.length, 2);
  assert.deepEqual(history.items[1].command.delivery, candidate);
  assert.ok(!JSON.stringify(history).includes(source));
});

test('replacement preview identifies superseded shares and the original approval cannot follow a new review grant', async (t) => {
  const old = content('Old'),
    oldData = Buffer.from(JSON.stringify('Old'));
  const { api, reviewer, source, plan, preview, send, run, options, grant } = await setup(t, old);
  writeFileSync(source, oldData);
  const first = await run(['preview', ...options, '--plan', plan]);
  assert.equal(first.command.delivery, undefined);
  await run(send(first.digest, 'first'));
  unlinkSync(plan);
  await reviewer.apply(
    request('restart', {
      expected: 2,
      rev: 1,
      window: 1,
      candidate: candidateId(old),
      reason: 'Try another device',
    }),
  );
  writeFileSync(source, file);
  const p = await run(preview);
  assert.equal(p.previous.window, 2);
  assert.equal(p.command.window, 1);
  assert.deepEqual(p.previous.shares, [{ seq: 2, component: 'app', artifact: bytesHash(oldData) }]);
  assert.match(p.effect, /Remove all prior file shares/);
  assert.match(p.effect, /verification/);
  assert.equal((await reviewer.artifact('w', 2)).content, oldData.toString('base64'));
  await grant('qa', 'reviewer', 1);
  await assert.rejects(run(send(p.digest)), { code: 'STALE' });
  assert.equal((await api.result('w')).work.candidate, candidateId(old));
  unlinkSync(plan);
  const replacement = await run(preview);
  assert.equal(replacement.command.recipientEpoch, 2);
  const receipt = await run(send(replacement.digest, 'new'));
  assert.equal(receipt.seq, 4);
  assert.equal(receipt.window, 1);
  await assert.rejects(api.artifact('w', 2), { code: 'NOT_FOUND' });
  assert.equal((await api.artifact('w', 4)).content, file.toString('base64'));
});

test('a plan cannot change the destination, approval, audience, delivery metadata, file or version', async (t) => {
  const { api, source, plan, preview, run, send, grant } = await setup(t);
  const p = await run(preview);
  await assert.rejects(run(send(digest('different'))), { code: 'STALE' });
  await assert.rejects(run(send(p.digest), api, 'operator/different'), { code: 'STALE' });
  for (const extras of [
    ['--component', 'app'],
    ['--delivery', plan],
    ['--audience', 'work'],
    ['--until', '1'],
    ['--format', 'html'],
    ['--plan', plan],
  ]) {
    await assert.rejects(run([...send(p.digest), ...extras]));
  }
  write(plan, {
    ...p,
    command: { ...p.command, delivery: { ...candidate, summary: 'Unexpected metadata' } },
  });
  await assert.rejects(run(send(p.digest)), { code: 'STALE' });
  const { digest: ignored, ...redacted } = p;
  const changed = { ...redacted, arbitraryPath: source };
  const altered = digest(changed);
  write(plan, { ...changed, digest: altered });
  await assert.rejects(run(send(altered)), { code: 'STALE' });
  write(plan, p);
  writeFileSync(source, Buffer.alloc(file.length));
  await assert.rejects(run(send(p.digest)), { code: 'MISMATCH' });
  writeFileSync(source, file);
  await api.apply(request('assign', { expected: 1, reviewer: null, reason: 'Remove assignment' }));
  await assert.rejects(run(send(p.digest)), { code: 'ASSIGNMENT' });
  await api.apply(request('assign', { expected: 2, reviewer: 'qa', reason: 'Back to QA' }));
  await assert.rejects(run(send(p.digest)), { code: 'STALE' });
  unlinkSync(plan);
  const fresh = await run(preview);
  const rotated = new TeamClient(p.origin, project, await grant('maker', 'contributor', 1));
  await assert.rejects(run(send(fresh.digest), rotated), { code: 'STALE' });
  const after = await rotated.result('w');
  assert.equal(after.work.candidate, null);
  assert.deepEqual(after.artifacts, []);
});

test('plans and new delivery manifests reject links and explicit full options remain usable', async (t) => {
  const { api, source, plan, manifest, options, preview, run, send } = await setup(t);
  const p = await run(preview);
  const alias = plan + '.alias';
  linkSync(plan, alias);
  await assert.rejects(run(send(p.digest)), { code: 'INVALID_FILE' });
  unlinkSync(alias);
  unlinkSync(plan);
  symlinkSync(source, plan);
  await assert.rejects(run(send(p.digest)), { code: 'INVALID_FILE' });
  unlinkSync(plan);
  symlinkSync(manifest, alias);
  await assert.rejects(run(['preview', ...options, '--plan', plan, '--delivery', alias]), {
    code: 'INVALID_FILE',
  });
  await assert.rejects(run(['preview', ...options, '--delivery', manifest]));
  const args = [
    ...options,
    '--until',
    String(Date.now() + 900000),
    '--delivery',
    manifest,
    '--audience',
    'work',
  ];
  const view = await run(['preview', ...args]);
  assert.equal(view.command.recipient, null);
  const sendRaw = () => run(['send', ...args, '--approve', view.digest, '--request', 'direct']);
  write(manifest, { ...candidate, summary: 'New summary' });
  await assert.rejects(sendRaw(), { code: 'STALE' });
  write(manifest, candidate);
  const sent = await sendRaw();
  assert.equal(sent.seq, 2);
  const current = await api.result('w');
  assert.equal(current.artifacts[0].recipient, null);
});
