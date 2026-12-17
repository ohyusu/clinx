import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  existsSync,
  linkSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { artifactCommand } from '../dist/artifact-command.js';
import { bytesHash } from '../dist/identity.js';
import { TeamClient } from '../dist/remote.js';
import { serve } from '../dist/server.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { content, goal, personal, request, temp } from './helpers.mjs';

const bin = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
const project = 'team';
const bytes = Buffer.from([0, 255, 13, 10, 65, 0, 66]);
const filename = 'local-only.bin';
const save = (event, file) => ['save', 'w', '--event', String(event), '--file', file];

async function setup(t, reviewer = 'qa') {
  const cwd = temp(t);
  const { database: db } = await personal(t);
  const admin = { mode: 'team', token: await initTeam(db, project, 'owner') };
  const { token } = await setMember(db, project, admin, 'maker', ['contributor'], 0);
  const { token: qa } = await setMember(db, project, admin, 'qa', ['reviewer'], 0);
  const server = await serve({ db, project, team: true, artifacts: true });
  t.after(() => server.close());
  const { origin } = server;
  const maker = new TeamClient(origin, project, token);
  const candidate = content();
  candidate.components[0].artifact = bytesHash(bytes);
  await maker.apply(
    request('open', {
      expected: 0,
      goal: { ...goal, executor: 'maker', reviewer, independent: true },
      content: candidate,
    }),
  );
  const source = join(cwd, filename);
  writeFileSync(source, bytes);
  const until = Date.now() + 3600000;
  const options = [
    'w',
    '--component',
    'app',
    '--file',
    filename,
    '--format',
    'binary',
    '--until',
    String(until),
  ];
  const send = (digest, args = options) => [
    'send',
    ...args,
    '--approve',
    digest,
    '--request',
    'one',
  ];
  const command = (args, actor = token, team = origin) =>
    artifactCommand(
      new TeamClient(team, project, actor),
      args.map((value, i) => (args[i - 1] === '--file' ? resolve(cwd, value) : value)),
      team,
    );
  const cli = async (args, actor = token, team = origin) => {
    try {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [bin, 'artifact', ...args, '--project', project, '--json'],
        {
          cwd,
          env: {
            PATH: process.env.PATH,
            HOME: cwd,
            CLINX_HOME: cwd,
            CLINX_TEAM_ORIGIN: team,
            CLINX_TOKEN: actor,
          },
          timeout: 30000,
        },
      );
      return JSON.parse(stdout);
    } catch (e) {
      if (e.code !== 1 || !e.stdout) throw e;
      const { error } = JSON.parse(e.stdout);
      throw Object.assign(new Error(error.message), error);
    }
  };
  return { cwd, source, until, options, cli, command, send, origin, db, maker, admin, qa };
}

test('team CLI previews metadata, sends only the approved bytes and saves one private copy', async (t) => {
  const { cwd, source, until, options, cli, command, send, origin, db, maker, admin, qa } =
    await setup(t);
  assert.match(await cli(['send', '--help']), /--approve DIGEST/);
  const preview = await cli(['preview', ...options]);
  assert.equal(preview.origin, origin);
  assert.equal(preview.audience, 'reviewer');
  assert.equal(preview.command.project, project);
  assert.equal(preview.command.publisher, 'maker');
  assert.equal(preview.command.publisherEpoch, 1);
  assert.equal(preview.command.recipient, 'qa');
  assert.equal(preview.command.recipientEpoch, 1);
  assert.equal(preview.command.expiresAt, until);
  assert.equal(preview.command.artifact, bytesHash(bytes));
  assert.equal(preview.command.size, bytes.length);
  assert.match(preview.digest, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(preview).includes(filename));
  assert.ok(!JSON.stringify(preview).includes(bytes.toString('base64')));
  writeFileSync(source, 'changed');
  await assert.rejects(command(send(preview.digest)), { code: 'MISMATCH' });
  writeFileSync(source, bytes);
  await assert.rejects(command(send(preview.digest, [...options, '--audience', 'work'])), {
    code: 'STALE',
  });
  assert.equal((await maker.result('w')).work.seq, 1);
  const receipt = await cli(send(preview.digest));
  assert.equal(receipt.type, 'attach');
  assert.deepEqual(receipt, await maker.receipt('one'));
  await assert.rejects(command(send(preview.digest)), /clinx receipt one/);
  const history = JSON.stringify(await maker.history('w', 0));
  assert.ok(!history.includes(filename) && !history.includes(bytes.toString('base64')));

  const download = save(receipt.seq, 'copy.bin');
  const target = join(cwd, 'copy.bin');
  await assert.rejects(command(download, admin.token), { code: 'FORBIDDEN' });
  assert.ok(!existsSync(target));
  const saved = await cli(download, qa);
  assert.equal(saved.info.seq, receipt.seq);
  assert.deepEqual(readFileSync(target), bytes);
  assert.equal(statSync(target).mode & 0o777, 0o600);
  assert.equal(statSync(target).nlink, 1);
  writeFileSync(target, 'keep this');
  await assert.rejects(cli(download, qa), { code: 'EXISTS' });
  assert.equal(readFileSync(target, 'utf8'), 'keep this');
  assert.deepEqual(readdirSync(cwd).sort(), ['copy.bin', filename]);

  const disabled = await serve({ db, project, team: true });
  t.after(() => disabled.close());
  const again = save(receipt.seq, 'again.bin');
  await assert.rejects(command(again, qa, disabled.origin), /team serve --artifacts/);
  const removed = await cli(
    ['withdraw', 'w', '--event', String(receipt.seq), '--reason', 'Replaced', '--request', 'two'],
    admin.token,
    disabled.origin,
  );
  assert.equal(removed.type, 'detach');
  await assert.rejects(command(again, qa), { code: 'UNAVAILABLE' });
  assert.ok(!existsSync(join(cwd, 'again.bin')));
});

test('no implicit audience expansion, including when no reviewer is assigned', async (t) => {
  const { command, options, send, db, admin, cwd } = await setup(t, null);
  await assert.rejects(command(['preview', ...options]), /--audience work/);
  const shared = [...options, '--audience', 'work'];
  const view = await command(['preview', ...shared]);
  assert.equal(view.command.recipient, null);
  assert.equal(view.command.recipientEpoch, null);
  assert.match(view.access, /current and future/);
  const receipt = await command(send(view.digest, shared));
  const reader = await setMember(db, project, admin, 'later', ['reader'], 0);
  await command(save(receipt.seq, 'later.bin'), reader.token);
  assert.deepEqual(readFileSync(join(cwd, 'later.bin')), bytes);
});

test('new grants, expired deadlines, duplicate options and linked inputs cannot authorize sending', async (t) => {
  const { command, options, send, db, admin, cwd, maker, source } = await setup(t);
  const view = await command(['preview', ...options]);
  await setMember(db, project, admin, 'qa', ['reviewer'], 1);
  await assert.rejects(command(send(view.digest)), { code: 'STALE' });
  await assert.rejects(command(['preview', ...options.slice(0, -1), '1']), { code: 'EXPIRY' });
  await assert.rejects(command(['preview', ...options, '--file', filename]), { code: 'INPUT' });
  const other = join(cwd, 'link');
  linkSync(source, other);
  await assert.rejects(command(['preview', ...options]), { code: 'INVALID_FILE' });
  unlinkSync(other);
  symlinkSync(source, other);
  await assert.rejects(command(['preview', ...options.map((v) => (v === filename ? 'link' : v))]), {
    code: 'INVALID_FILE',
  });
  symlinkSync(cwd, join(cwd, 'alias'), 'dir');
  await assert.rejects(
    command(['preview', ...options.map((v) => (v === filename ? 'alias/' + filename : v))]),
    { code: 'INVALID_FILE' },
  );
  assert.equal((await maker.result('w')).work.seq, 1);
});

test('save rejects an expired listing, changed metadata and incorrect bytes before creating any file', async (t) => {
  const { command, options, send, cwd, maker, origin } = await setup(t);
  const preview = await command(['preview', ...options]);
  const { seq } = await command(send(preview.digest));
  const listed = await maker.result('w');
  const data = await maker.artifact('w', seq);
  const path = join(cwd, 'reject.bin');
  symlinkSync(cwd, join(cwd, 'alias'), 'dir');
  await assert.rejects(command(save(seq, 'alias/reject.bin')), { code: 'INVALID_FILE' });
  await assert.rejects(command(['preview', ...options]), { code: 'DUPLICATE' });
  const run = (result, reply) =>
    artifactCommand(
      {
        me: () => maker.me(),
        result: async () => result,
        artifact: async () => reply,
      },
      save(seq, path),
      origin,
    );
  await assert.rejects(run({ ...listed, artifacts: [{ ...data.info, expiresAt: 1 }] }, data), {
    code: 'UNAVAILABLE',
  });
  await assert.rejects(run(listed, { ...data, info: { ...data.info, format: 'text' } }), {
    code: 'MISMATCH',
  });
  await assert.rejects(
    run(listed, { ...data, content: Buffer.alloc(bytes.length).toString('base64') }),
    { code: 'ARTIFACT_MISMATCH' },
  );
  assert.ok(!existsSync(path));
});

test('the service expires an event before a fresh CLI save, with withdrawal still available', async (t) => {
  const { command, cli, options, send, cwd, maker, until } = await setup(t);
  const view = await command(['preview', ...options]);
  const { seq } = await command(send(view.digest));
  const now = Date.now;
  const clock = t.mock.method(Date, 'now', () => now() + 3600001);
  try {
    const { artifacts } = await maker.result('w');
    assert.equal(artifacts[0].expiresAt, until);
    assert.equal(artifacts[0].status, 'expired');
    await assert.rejects(cli(save(seq, 'expired.bin')), { code: 'UNAVAILABLE' });
    assert.ok(!existsSync(join(cwd, 'expired.bin')));
    const receipt = await command([
      'withdraw',
      'w',
      '--event',
      String(seq),
      '--reason',
      'Expired',
      '--request',
      'two',
    ]);
    assert.equal(receipt.type, 'detach');
  } finally {
    clock.mock.restore();
  }
});
