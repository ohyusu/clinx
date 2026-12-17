import { agree } from '../dist/schema.js';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { rehearsal } from '../dist/context/rehearsal.js';
import { handoff, repairHandoff } from '../dist/handoff.js';
import { digest } from '../dist/identity.js';
import { prepareCommand } from '../dist/prepare.js';
import { packageReturn, readReturn, returnKey } from '../dist/return.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { content, deliver, goal, open, personal, request, target, temp } from './helpers.mjs';

const capture =
  /clinx capture --root \. --file BUILD\.json --return-to ([a-f0-9]{64}) --save RESULT\.json --json/;

async function setup(t) {
  const { api } = await personal(t);
  await open(api);
  const view = await api.result('w');
  return { api, view, key: returnKey(view.work) };
}

test('a handoff can be used outside the workspace to capture an offline manifest without submitting or overwriting it', async (t) => {
  const { api, view, key } = await setup(t);
  const note = handoff(view, 'builder');
  assert.equal(capture.exec(note.text)?.[1], key);
  assert.match(note.text, /占位路径/);
  assert.match(note.text, /不覆盖.*不复制.*不自动发送/);
  const cwd = temp(t);
  const scratch = temp(t);
  const build = join(scratch, 'build.json');
  const save = join(scratch, 'return.json');
  const home = join(scratch, 'no-workspace');
  const bin = fileURLToPath(new URL('../bin/clinx.mjs', import.meta.url));
  const run = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [bin, ...args, '--json'], {
          cwd,
          env: { HOME: scratch, CLINX_HOME: home, PATH: process.env.PATH },
          timeout: 20000,
        })
      ).stdout,
    );
  for (const name of ['settings', 'input', 'recipe', 'page'])
    writeFileSync(join(cwd, name), 'local bytes for ' + name);
  writeFileSync(
    build,
    JSON.stringify({
      label: 'West',
      summary: 'Ready for independent checks',
      configuration: 'settings',
      components: [{ id: 'web', source: ['input'], recipe: 'recipe', artifact: 'page' }],
    }),
  );
  const args = ['capture', '--root', '.', '--file', build, '--return-to', key, '--save', save];
  const result = await run(...args);
  const bytes = readFileSync(save, 'utf8');
  const packet = JSON.parse(bytes);
  assert.equal(result.submitted, false);
  assert.equal(result.digest, packet.digest);
  assert.equal(statSync(save).mode & 0o077, 0);
  assert.ok(!bytes.includes(cwd));
  assert.ok(!bytes.includes(scratch));
  assert.doesNotMatch(bytes, /local bytes|Keep the same city/);
  const candidate = readReturn(view.work, packet);
  assert.equal(candidate.label, 'West');
  assert.deepEqual(packageReturn(key, candidate), packet);
  await assert.rejects(run(...args));
  assert.equal(readFileSync(save, 'utf8'), bytes);
  const source = join(scratch, 'work.json');
  writeFileSync(source, JSON.stringify(view));
  const prepared = await run(
    'prepare',
    '--from',
    source,
    '--request',
    'return-1',
    '--deliver',
    save,
  );
  assert.equal(prepared.command.type, 'deliver');
  assert.equal(prepared.command.expected, view.work.seq);
  assert.deepEqual(prepared.command.content, candidate);
  assert.deepEqual(prepared.command.returnRef, { key, digest: packet.digest });
  assert.ok(!existsSync(home));
  assert.deepEqual(await api.result('w'), view);
});

test('a return grants no role and a change between preparation and submission cannot target a different work', async (t) => {
  const { database } = await personal(t);
  const project = 'public';
  const admin = { mode: 'team', token: await initTeam(database, project, 'lead') };
  async function contributor(id) {
    const { token } = await setMember(database, project, admin, id, ['contributor'], 0);
    return new Workspace(database, project, { mode: 'team', token });
  }
  const maker = await contributor('maker');
  const other = await contributor('other');
  const scope = { ...goal, independent: true, executor: 'maker', reviewer: null };
  await open(maker, scope);
  await maker.apply(request('open', { expected: 0, goal: scope }, 'other-work'));
  const view = await maker.result('w');
  const key = capture.exec(handoff(view, 'builder').text)[1];
  const packet = packageReturn(key, content());
  const { command } = prepareCommand(view, 'submit', 'deliver', packet);
  await assert.rejects(other.apply(command), { code: 'ASSIGNMENT' });
  await assert.rejects(maker.apply({ ...command, work: 'other-work' }), { code: 'RETURN_STALE' });
  await assert.rejects(maker.apply({ ...command, content: content('changed') }), {
    code: 'RETURN_DIGEST',
  });
  assert.equal((await maker.result('other-work')).work.candidate, null);
  const revision = await maker.apply(
    request('revise', {
      expected: view.work.seq,
      goal: { ...scope, title: 'Revised search' },
      reason: 'Confirm the changed requirement',
    }),
  );
  await assert.rejects(maker.apply(command), { code: 'STALE' });
  await assert.rejects(maker.apply({ ...command, expected: revision.seq, rev: revision.rev }), {
    code: 'RETURN_STALE',
  });
  const current = await maker.result('w');
  const updated = packageReturn(returnKey(current.work), content());
  const reviewed = prepareCommand(current, 'submit-new', 'deliver', updated).command;
  const receipt = await maker.apply(reviewed);
  assert.deepEqual(await maker.apply(reviewed), receipt);
  const result = await maker.result('w');
  assert.equal(result.work.seq, revision.seq + 1);
  assert.equal(result.passing, 0);
  assert.equal(result.accepted, false);
});

test('the identifier binds the exact work including the goal, actor assignment and version', async (t) => {
  const { view, key } = await setup(t);
  const w = view.work;
  const packet = packageReturn(key, content());
  assert.deepEqual(Object.keys(packet).sort(), ['content', 'digest', 'key', 'kind']);
  assert.equal(packet.kind, 'clinx-return');
  assert.equal(packet.digest, digest({ kind: packet.kind, key, content: packet.content }));
  assert.equal(returnKey({ ...w, goal: { ...w.goal } }), key);
  assert.deepEqual(
    readReturn(w, { digest: packet.digest, content: packet.content, key, kind: packet.kind }),
    content(),
  );
  for (const patch of [
    { project: 'another' },
    { work: 'other' },
    { createdBy: 'maker' },
    { assigned: 'next' },
    { goal: { ...w.goal, detail: 'Change the search filter' } },
    { rev: w.rev + 1 },
    { seq: w.seq + 1 },
    { window: w.window + 1 },
    { windowOpened: w.windowOpened + 1 },
    { updatedAt: w.updatedAt + 1 },
    { candidate: digest('previous') },
  ]) {
    const changed = { ...w, ...patch };
    assert.notEqual(returnKey(changed), key);
    assert.throws(() => readReturn(changed, packet), { code: 'RETURN_STALE' });
  }
});

test('a return accepts only an intact manifest and never promotes extra fields to authorization or evidence', async (t) => {
  const { view, key } = await setup(t);
  const packet = packageReturn(key, content());
  const check = (value, code) => assert.throws(() => readReturn(view.work, value), { code });
  for (const value of [
    null,
    {},
    { ...packet, kind: 'other' },
    { ...packet, key: 'copy' },
    { ...packet, approved: true },
    { ...packet, content: { ...packet.content, observations: [] } },
    { ...packet, content: { ...packet.content, summary: ' ' + packet.content.summary } },
    {
      ...packet,
      content: {
        ...packet.content,
        components: [{ ...packet.content.components[0], root: 'local' }],
      },
    },
    { ...packet, content: { ...packet.content, preview: 'file:///private/testing' } },
    JSON.parse('{"__proto__":{},' + JSON.stringify(packet).slice(1)),
  ])
    check(value, 'RETURN_INVALID');
  check({ ...packet, digest: digest('different') }, 'RETURN_DIGEST');
  check({ ...packet, content: { ...packet.content, summary: 'changed' } }, 'RETURN_DIGEST');
  check({ ...packet, key: digest('other') }, 'RETURN_DIGEST');
  assert.throws(() => packageReturn('invalid', content()), { code: 'RETURN_INVALID' });
  assert.throws(() => packageReturn(key, { ...content(), feedback: [] }), {
    code: 'RETURN_INVALID',
  });
  assert.throws(() => packageReturn(key, { ...content(), components: [] }), {
    code: 'RETURN_INVALID',
  });
});

test('a reviewer, unresolved scope, investigation or incomplete view never offers a return command', async (t) => {
  const { view } = await setup(t);
  const w = view.work;
  const g = w.goal;
  for (const finish of ['change', 'preview', 'improvement']) {
    const v = { ...view, work: { ...w, goal: { ...g, finish } } };
    v.work.agreement = agree(w.project, w.work, w.rev, 1, v.work.goal);
    assert.match(handoff(v, 'builder').text, capture);
    assert.doesNotMatch(handoff(v, 'reviewer').text, /--return-to/);
  }
  const { topic, question } = rehearsal('filters');
  for (const patch of [
    { archived: true },
    { pending: { id: 'test', approval: digest('existing'), actor: 'self', epoch: 1, at: 1 } },
    { goal: { ...g, finish: 'diagnosis' } },
    { goal: { ...g, finish: 'release' } },
    { goal: { ...g, restrictions: ['只读检查'] } },
    {
      goal: {
        ...g,
        detail: 'Keep the applied filter when moving to the next page',
        pendingRule: { topic, question },
      },
    },
  ]) {
    const work = { ...w, ...patch };
    work.agreement = agree(w.project, w.work, w.rev, 1, work.goal);
    const note = handoff({ ...view, work }, 'builder');
    if (work.goal.restrictions.includes('只读检查')) {
      assert.match(note.text, /保持工程不变/);
      assert.doesNotMatch(note.text, /交回可运行成果/);
    }
    assert.doesNotMatch(note.text, /--return-to/);
    const packet = packageReturn(returnKey(work), content());
    assert.throws(() => readReturn(work, packet), { code: 'RETURN_SCOPE' });
  }
  for (const patch of [
    { complete: false },
    { content: content() },
    { work: { ...w, candidate: digest('lost') } },
  ])
    assert.doesNotMatch(handoff({ ...view, ...patch }, 'builder').text, /--return-to/);
});

test('repair uses the live work rather than the original report for a return and withholds instructions if details are missing', async (t) => {
  const { api, view, key } = await setup(t);
  const first = await deliver(api, view.work);
  const issue = {
    check: 'page',
    combination: 'local',
    description: 'Search changed',
    reproduction: { before: 'East', steps: ['Next page'], after: 'West' },
  };
  const r = await api.apply(request('feedback', { ...target(first), issue }));
  const broken = await api.result('w');
  const id = broken.issues[0].id;
  assert.equal(capture.exec(repairHandoff(broken, id).text)?.[1], returnKey(broken.work));
  const same = packageReturn(returnKey(broken.work), { ...content(), label: 'Rename only' });
  assert.throws(() => readReturn(broken.work, same), { code: 'SAME_CONTENT' });
  await deliver(api, r, content('second'));
  const updated = await api.result('w');
  const note = repairHandoff(updated, id);
  assert.equal(note.original.candidate, first.candidate);
  assert.equal(capture.exec(note.text)?.[1], returnKey(updated.work));
  assert.throws(() => readReturn(updated.work, packageReturn(key, content('third'))), {
    code: 'RETURN_STALE',
  });
  delete updated.issues[0].reproduction;
  assert.doesNotMatch(repairHandoff(updated, id).text, /--return-to/);
  updated.work.goal.finish = 'diagnosis';
  assert.throws(() => repairHandoff(updated, id));
  updated.work.agreement = agree(
    updated.work.project,
    updated.work.work,
    updated.work.rev,
    1,
    updated.work.goal,
  );
  updated.issues[0].reproduction = issue.reproduction;
  assert.doesNotMatch(repairHandoff(updated, id).text, /--return-to/);
});
