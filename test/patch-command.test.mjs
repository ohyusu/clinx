import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { writeFileSync, symlinkSync, linkSync, existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { personal, temp, open, goal } from './helpers.mjs';
import { livePatch, offlinePatch } from '../dist/patch-command.js';
import { prepareCommand } from '../dist/prepare.js';
import { bytesHash } from '../dist/identity.js';

const patch = {
  kind: 'patch',
  summary: 'Keep the end',
  baseline: 'local source',
  protected: 'start',
  unverified: 'tests',
  diff: '--- a/span.js\n+++ b/span.js\n@@ -2 +2 @@\n-end\n+end + 1\n',
};
const draft = {
  ...goal,
  title: 'Keep the end',
  detail: 'Review this edge',
  finish: 'change',
  result: 'patch',
  limit: 'patch-text',
};
const write = (dir, name, data) => {
  const file = join(dir, name);
  writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  return file;
};
const cli = resolve('bin/clinx.mjs');
function run(dir, state, args, expected = 0, json = true) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [cli, 'patch', ...args, ...(json ? ['--json'] : [])],
    { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, CLINX_HOME: state } },
  );
  assert.equal(status, expected, stdout + stderr);
  assert(!stdout.includes('private-original') && !stderr.includes('private-original'));
  return json ? JSON.parse(stdout || stderr) : stdout;
}
async function fixture(t) {
  const { api, dir: state } = await personal(t);
  const dir = temp(t);
  const file = write(dir, 'private-original', 'not to be sent\nend\n');
  const arg = ['--file', 'span.js', file];
  const answer = run(dir, state, ['bind', '--answer', write(dir, 'answer', patch), ...arg]);
  assert.equal(answer.bases[0].sha256, bytesHash(readFileSync(file)));
  await open(api, draft);
  await api.apply(prepareCommand(await api.result('w'), 'reply-id', 'reply', answer).command);
  const view = await api.result('w');
  return { api, dir, state, file, arg, answer, view };
}

test('check explicit originals from another directory, distinguish snapshot, live, drift and conflict', async (t) => {
  const { dir, state, file, arg, view, api } = await fixture(t);
  const live = ['check', '--work', 'w', ...arg];
  const local = join(dir, 'absent-state');
  const saved = ['check', '--from', write(dir, 'view', view), ...arg];
  const result = run(dir, state, live);
  assert.equal(result.source, 'workspace');
  assert.equal(result.state, 'match');
  assert.equal(result.digest, view.work.reply.digest);
  assert.equal(result.event, view.work.reply.event);
  assert.equal(run(dir, local, saved).source, 'snapshot');
  assert(!existsSync(local));
  assert(!JSON.stringify(result).includes(view.answer.bases[0].sha256));
  assert.match(run(dir, state, live, 0, false), /未验收/u);
  assert.equal(run(dir, state, live.slice(0, 3), 1).state, 'incomplete');
  writeFileSync(file, 'different secret\nend\n');
  const drift = run(dir, state, live, 1);
  assert.equal(drift.items[0].state, 'different');
  for (const hidden of ['different secret', dir, bytesHash(readFileSync(file))])
    assert(!JSON.stringify(drift).includes(hidden));
  assert(!drift.note.includes('span.js'));
  writeFileSync(file, 'different secret\nnew\n');
  assert.deepEqual(run(dir, state, saved, 1).items[0], {
    path: 'span.js',
    hunks: 1,
    state: 'mismatch',
    line: 2,
  });
  assert.equal(readFileSync(file, 'utf8'), 'different secret\nnew\n');
  assert.equal((await api.result('w')).work.seq, view.work.seq);
  assert.equal((await api.result('w')).accepted, false);
});

test('only the same current patch and scope can finish a workspace comparison', async (t) => {
  const { view, dir, arg } = await fixture(t);
  const command = livePatch(['check', '--work', 'w', ...arg]);
  for (const change of [
    (v) => v.work.seq++,
    (v) => (v.recipientEpoch = 2),
    (v) => (v.work.archived = true),
    (v) => (v.answer.summary = 'other'),
    (v) => (v.work.reply.by = 'someone'),
    (v) => (v.scope.edit = 'workspace'),
    (v) => (v.answer.bases[0].sha256 = '0'.repeat(64)),
    (v) => (v.work.reply.event = 1),
    (v) => (v.work.project = 'elsewhere'),
  ]) {
    const next = structuredClone(view);
    change(next);
    const views = [view, next];
    await assert.rejects(command({ result: async () => views.shift() }, 'local'), (e) =>
      ['PATCH_REPLY', 'STALE'].includes(e.code),
    );
    assert.equal(views.length, 0);
  }
  await assert.rejects(command({ result: async () => view }, 'other'), { code: 'PATCH_REPLY' });
  const replies = [view];
  await assert.rejects(
    command(
      {
        result: async () => {
          if (!replies.length) throw Error('revoked');
          return replies.pop();
        },
      },
      'local',
    ),
    /revoked/,
  );
  const forged = structuredClone(view);
  forged.answer.diff += ' ';
  await assert.rejects(offlinePatch(['check', '--from', write(dir, 'saved', forged), ...arg]), {
    code: 'PATCH_REPLY',
  });
});

test('never use the header as a filename, duplicate an original, or overwrite existing fingerprints', async (t) => {
  const dir = temp(t);
  const original = write(dir, 'span.js', 'secret\nend\n');
  const second = join(dir, 'private-original');
  const link = join(dir, 'alias');
  symlinkSync(original, second);
  linkSync(original, link);
  const bind = ['bind', '--answer', write(dir, 'raw', patch)];
  const arg = ['--file', 'span.js', original];
  const bound = await offlinePatch([...bind, ...arg]);
  const multiple = { ...patch, diff: patch.diff + patch.diff.replaceAll('span.js', 'two.js') };
  for (const args of [
    bind,
    [...bind, ...arg, ...arg],
    [...bind, '--file', 'extra', original],
    [...bind, '--file', 'span.js', second],
    ['bind', '--answer', write(dir, 'bound', bound), ...arg],
    ['bind', '--answer', write(dir, 'two', multiple), ...arg, '--file', 'two.js', link],
  ]) {
    await assert.rejects(
      offlinePatch(args),
      (e) => ['PATCH_BIND', 'PATCH_FILE', 'INPUT'].includes(e.code) && !e.message.includes(dir),
    );
  }
  const state = join(dir, 'absent');
  run(dir, state, ['check', '--work', 'w', ...arg], 1);
  assert(!existsSync(state));
});
