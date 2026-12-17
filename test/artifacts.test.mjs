import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { LocalDatabase, TeamDatabase } from '../dist/storage/database.js';
import { initTeam, setMember } from '../dist/storage/access.js';
import { Workspace } from '../dist/task.js';
import { newId, bytesHash, digest } from '../dist/identity.js';
import { artifactMaxBytes } from '../dist/schema.js';
import { decodeArtifact, maxLifetime } from '../dist/artifacts.js';
import { auditPage } from '../dist/operations/audit.js';
import { backup, restore } from '../dist/operations/recovery.js';
import { inspectSnapshot } from '../dist/operations/health.js';
import { snapshot } from '../dist/operations/snapshot.js';
import { candidateId } from '../dist/verify.js';
import {
  temp,
  goal,
  content,
  request,
  target,
  personal,
  record,
  observe,
  opinion,
} from './helpers.mjs';

const bytes = Buffer.from('Train to North · 10:50\n'),
  body = bytes.toString('base64');
const manifest = content();
manifest.components[0].artifact = bytesHash(bytes);
const agreed = { ...goal, executor: 'author', reviewer: 'qa', independent: true };
async function office(t, pg = false, files = manifest) {
  const state = temp(t);
  const db = pg
    ? await TeamDatabase.open(process.env.CLINX_TEST_POSTGRES, true)
    : new LocalDatabase(state);
  t.after(() => db.close());
  const project = newId(),
    admin = { mode: 'team', token: await initTeam(db, project, 'lead') };
  const owner = new Workspace(db, project, admin);
  async function grant(actor, roles, epoch = 0, limit) {
    const { token } = await setMember(db, project, admin, actor, roles, epoch, limit);
    return new Workspace(db, project, { mode: 'team', token });
  }
  const writer = await grant('author', ['contributor']);
  await writer.apply(
    request('open', {
      expected: 0,
      goal: { ...agreed, reviewer: null },
      ...(files ? { content: files } : {}),
    }),
  );
  const qa = await grant('qa', ['reviewer'], 0, { work: 'w', expiresAt: Date.now() + 600000 });
  const reader = await grant('reader', ['reader']),
    other = await grant('other', ['contributor', 'reviewer', 'verifier']);
  const first = await writer.apply(
    request('assign', { expected: 1, reviewer: 'qa', reason: 'Review' }),
  );
  const upload = (r = first, changes = {}) =>
    request('attach', {
      ...target(r),
      project,
      publisher: 'author',
      publisherEpoch: 1,
      recipient: 'qa',
      recipientEpoch: 1,
      component: 'app',
      size: bytes.length,
      artifact: bytesHash(bytes),
      format: 'text',
      expiresAt: Date.now() + 600000,
      ...changes,
    });
  return { state, db, owner, project, grant, writer, qa, reader, other, first, upload };
}

const remove = (r, event = r.seq) =>
  request('detach', {
    ...target(r),
    event,
    reason: 'Finished',
    component: 'app',
    artifact: bytesHash(bytes),
  });
const everyone = { recipient: null, recipientEpoch: null };
const absent = (api, seq) => assert.rejects(api.artifact('w', seq), { code: 'NOT_FOUND' });

for (const driver of ['sqlite', ...(process.env.CLINX_TEST_POSTGRES ? ['postgres'] : [])]) {
  test(
    driver + ' file receipts bind the author, revision, content, audience and current grant',
    async (t) => {
      const { writer, first, reader, other, owner, qa, grant, upload, project } = await office(
        t,
        driver === 'postgres',
      );
      const initial = await qa.result('w');
      const c = upload();
      await assert.rejects(writer.apply(c), { code: 'FORBIDDEN' });
      await assert.rejects(other.attach(c, body), { code: 'ASSIGNMENT' });
      await assert.rejects(writer.attach({ ...c, project: project + 'x' }, body), {
        code: 'ASSIGNMENT',
      });
      await assert.rejects(writer.attach({ ...c, recipient: 'other' }, body), {
        code: 'ASSIGNMENT',
      });
      await assert.rejects(writer.attach({ ...c, recipientEpoch: null }, body), {
        code: 'ASSIGNMENT',
      });
      await assert.rejects(
        writer.attach({ ...c, expiresAt: Date.now() + maxLifetime + 30000 }, body),
        { code: 'EXPIRED' },
      );
      await assert.rejects(writer.attach({ ...c, expiresAt: Date.now() - 1 }, body), {
        code: 'EXPIRED',
      });
      await assert.rejects(writer.attach({ ...c, component: 'missing' }, body), {
        code: 'ARTIFACT_MISMATCH',
      });
      await assert.rejects(writer.attach({ ...c, artifact: bytesHash('B'), size: 1 }, 'Qg=='), {
        code: 'ARTIFACT_MISMATCH',
      });
      const [a, b] = await Promise.all([writer.attach(c, body), writer.attach(c, body)]);
      assert.deepEqual(a, b);
      assert.equal(a.seq, first.seq + 1);
      await assert.rejects(writer.attach(c, body + ' '), { code: 'ARTIFACT_MISMATCH' });
      await assert.rejects(writer.attach({ ...c, format: 'html' }, body), {
        code: 'REQUEST_REUSED',
      });
      await assert.rejects(writer.attach(upload(a), body), { code: 'DUPLICATE' });
      for (const user of [qa, writer]) {
        assert.deepEqual(decodeArtifact(await user.artifact('w', a.seq)), bytes);
        assert.ok(!JSON.stringify(await user.history('w')).includes(body));
      }
      for (const user of [reader, other, owner]) await absent(user, a.seq);
      assert.deepEqual((await reader.result('w')).artifacts, []);
      assert.equal((await owner.result('w')).artifacts.length, 1);
      const v = await qa.result('w');
      assert.equal(v.evidence, initial.evidence);
      assert.equal(v.accepted, false);
      assert.equal(v.passing, 0);
      await assert.rejects(qa.apply(remove(a)), { code: 'FORBIDDEN' });
      const assigned = await owner.apply(
        request('assign', { expected: a.seq, reviewer: 'other', reason: 'Handoff' }),
      );
      await absent(other, a.seq);
      const back = await owner.apply(
        request('assign', { expected: assigned.seq, reviewer: 'qa', reason: 'Return' }),
      );
      await absent(qa, a.seq);
      assert.equal((await writer.result('w')).artifacts[0].status, 'inactive');
      const cleared = await owner.apply(remove(back, a.seq));
      const next = await writer.attach(upload(cleared), body);
      const again = await grant('qa', ['reviewer'], 1);
      await absent(again, next.seq);
      const withdrawn = await writer.apply(remove(next));
      await assert.rejects(writer.attach(upload(withdrawn), body), { code: 'ASSIGNMENT' });
      const shared = await writer.attach(upload(withdrawn, everyone), body);
      const later = await grant('later', ['reader']);
      assert.deepEqual(decodeArtifact(await later.artifact('w', shared.seq)), bytes);
      await writer.apply(
        request('open', { expected: 0, goal: { ...agreed, reviewer: null } }, 'different'),
      );
      const unrelated = await grant('limited', ['reader'], 0, {
        work: 'different',
        expiresAt: Date.now() + 120000,
      });
      await absent(unrelated, shared.seq);
      await grant('author', ['contributor'], 1);
      await absent(later, shared.seq);
      await owner.apply(remove(shared));
      assert.deepEqual((await owner.result('w')).artifacts, []);
    },
  );

  test(
    driver +
      ' a new delivery, revised goal and archive remove bodies, receipts cannot reattach them',
    async (t) => {
      const { writer, qa, owner, upload, db, project } = await office(t, driver === 'postgres');
      const c = upload();
      const a = await writer.attach(c, body);
      const again = await qa.apply(request('restart', { ...target(a), reason: 'Observe again' }));
      await qa.artifact('w', a.seq);
      const second = await writer.apply(
        request('deliver', {
          rev: 1,
          expected: again.seq,
          content: { ...manifest, label: 'Edition two', configuration: digest('new flags') },
        }),
      );
      assert.deepEqual(await writer.attach(c, body), a);
      await absent(qa, a.seq);
      const b = await writer.attach(upload(second), body);
      await assert.rejects(owner.apply(remove(b, a.seq)), { code: 'NOT_FOUND' });
      const revised = await writer.apply(
        request('revise', {
          expected: b.seq,
          reason: 'New goal',
          goal: { ...agreed, title: 'Route' },
        }),
      );
      await absent(qa, b.seq);
      const redelivered = await writer.apply(
        request('deliver', { rev: 2, expected: revised.seq, content: manifest }),
      );
      const d = await writer.attach(upload(redelivered), body);
      const archived = await writer.apply(
        request('archive', { expected: d.seq, reason: 'Closed' }),
      );
      await writer.apply(request('reopen', { expected: archived.seq, reason: 'Another attempt' }));
      await absent(qa, d.seq);
      assert.deepEqual(
        await db.transact(project, false, (tx) =>
          tx.rows('SELECT seq FROM cx_files WHERE project=$1', project),
        ),
        [],
      );
    },
  );
}

test('a pending probe does not prevent withdrawal and remains pending across inspection', async (t) => {
  const { writer, qa, other, upload, state } = await office(t);
  const a = await writer.attach(upload(), body);
  const operation = newId();
  const pending = await other.reserveProbe(
    request('reserve', { ...target(a), operation, approval: digest('check') }),
  );
  const removed = await writer.apply(remove(pending, a.seq));
  await absent(qa, a.seq);
  assert.equal((await qa.result('w')).work.pending.id, operation);
  const image = await snapshot({ state });
  inspectSnapshot(image);
  assert.equal(image.tables.cx_files.length, 0);
  await assert.rejects(writer.attach(upload(removed), body), { code: 'PENDING' });
  await other.apply(
    request('reconcile', {
      ...target(removed),
      operation,
      confirmedStopped: true,
      reason: 'Checked original operation',
    }),
  );
  inspectSnapshot(await snapshot({ state }));
});

test('sealed file recovery checks exact bytes and rejects deleted, mismatched and resurrected rows', async (t) => {
  const { writer, qa, upload, state, db, project } = await office(t);
  const a = await writer.attach(upload(), body);
  const image = await snapshot({ state });
  inspectSnapshot(image);
  assert.ok(!JSON.stringify(auditPage(image, 'files', 0, 20)).includes(body));
  const folder = temp(t),
    path = join(folder, 'backup');
  const saved = await backup({ state }, path);
  const recovered = await restore(path, saved.sha256, join(folder, 'sealed'));
  assert.equal(recovered.verified, true);
  assert.equal(recovered.sealed, true);
  const [file] = image.tables.cx_files.splice(0);
  assert.throws(() => inspectSnapshot(image), { code: 'INCONSISTENT' });
  image.tables.cx_files.push({ ...file, content: body.slice(0, -4) + 'AAAA' });
  assert.throws(() => inspectSnapshot(image), { code: 'ARTIFACT_MISMATCH' });
  await db.transact(project, true, (tx) =>
    tx.run('UPDATE cx_files SET content=$1 WHERE project=$2', 'changed', project),
  );
  await assert.rejects(qa.artifact('w', a.seq), { code: 'ARTIFACT_MISMATCH' });
  await writer.apply(remove(a));
  const after = await snapshot({ state });
  after.tables.cx_files.push(file);
  assert.throws(() => inspectSnapshot(after), { code: 'INCONSISTENT' });
});

test('quota counts inactive components until withdrawal, including exact 8 MiB byte boundary', async (t) => {
  const large = Buffer.alloc(artifactMaxBytes, 7),
    hash = bytesHash(large),
    payload = large.toString('base64');
  const files = {
    ...manifest,
    components: [
      ...manifest.components,
      ...['one', 'two'].map((id) => ({ ...manifest.components[0], id, artifact: hash })),
    ],
  };
  const { writer, qa, upload, first, grant } = await office(t, false, files);
  const a = await writer.attach(
    upload(first, { component: 'one', artifact: hash, size: large.length }),
    payload,
  );
  assert.deepEqual(decodeArtifact(await qa.artifact('w', a.seq)), large);
  const b = await writer.attach(
    upload(a, { component: 'two', artifact: hash, size: large.length }),
    payload,
  );
  await grant('qa', [], 1);
  await assert.rejects(writer.attach(upload(b, everyone), body), { code: 'QUOTA' });
  await assert.rejects(writer.attach(upload(b, { ...everyone, size: large.length + 1 }), payload), {
    name: 'ZodError',
  });
});
test('personal work never exposes an upload API', async (t) => {
  const { api } = await personal(t);
  await assert.rejects(api.attach({}, body), { code: 'SCOPE' });
  await assert.rejects(api.artifact('w', 1), { code: 'SCOPE' });
});

for (const driver of ['sqlite', ...(process.env.CLINX_TEST_POSTGRES ? ['postgres'] : [])]) {
  test(
    driver +
      ' initial delivery and file are one operation, including competing writes and receipt recovery',
    async (t) => {
      const pg = driver === 'postgres';
      const { writer, qa, other, upload, first, state } = await office(t, pg, null);
      const view = await writer.result('w');
      assert.equal(view.work.author, null);
      assert.equal(view.recipientEpoch, 1);
      assert.equal((await other.result('w')).recipientEpoch, null);
      const command = upload(first, {
        delivery: manifest,
        candidate: candidateId(manifest),
        window: 1,
      });
      await assert.rejects(writer.apply(command), { code: 'FORBIDDEN' });
      await assert.rejects(writer.attach({ ...command, window: 2 }, body), {
        code: 'WRONG_TARGET',
      });
      await assert.rejects(writer.attach({ ...command, candidate: digest('wrong') }, body), {
        code: 'WRONG_TARGET',
      });
      await assert.rejects(other.attach({ ...command, publisher: 'other' }, body), {
        code: 'ASSIGNMENT',
      });
      const results = await Promise.allSettled([
        writer.attach(command, body),
        writer.attach({ ...command, requestId: newId() }, body),
      ]);
      const good = results.filter((x) => x.status === 'fulfilled');
      assert.equal(good.length, 1);
      assert.equal(results.find((x) => x.status === 'rejected').reason.code, 'STALE');
      const r = good[0].value;
      assert.deepEqual(await writer.attach({ ...command, requestId: r.requestId }, body), r);
      assert.equal(r.seq, first.seq + 1);
      assert.deepEqual((await writer.edition('w', r.seq)).content, manifest);
      assert.deepEqual(decodeArtifact(await qa.artifact('w', r.seq)), bytes);
      assert.equal((await qa.result('w')).accepted, false);
      if (!pg) inspectSnapshot(await snapshot({ state }));
    },
  );
  test(
    driver +
      ' reject a late file failure without losing any earlier approval, delivery, file or sequence',
    async (t) => {
      const pg = driver === 'postgres';
      const { writer, qa, other, upload, state } = await office(t, pg);
      const file = await writer.attach(upload(), body);
      const observation = await record(other, file, [
        observe(manifest),
        observe(manifest, 'query'),
      ]);
      const view = await qa.result('w');
      const accepted = await qa.apply(
        request('review', {
          ...target(observation),
          opinions: [opinion('page'), opinion('query')],
          evidence: view.evidence,
        }),
      );
      const before = await qa.result('w');
      assert.equal(before.accepted, true);
      const delivery = {
        ...manifest,
        label: 'Updated configuration',
        configuration: digest('edited'),
      };
      const cmd = upload(accepted, { delivery, candidate: candidateId(delivery), window: 1 });
      // These failures are detected only after attempting to install the new candidate.
      for (const [diff, code] of [
        [{ component: 'absent' }, 'ARTIFACT_MISMATCH'],
        [{ recipientEpoch: 77 }, 'ASSIGNMENT'],
        [{ expiresAt: 1 }, 'EXPIRED'],
      ]) {
        await assert.rejects(writer.attach({ ...cmd, ...diff }, body), { code });
        assert.deepEqual(decodeArtifact(await qa.artifact('w', file.seq)), bytes);
        const current = await qa.result('w');
        assert.equal(current.evidence, before.evidence);
        assert.equal(current.accepted, true);
        assert.equal(current.work.seq, accepted.seq);
        await assert.rejects(writer.receipt(cmd.requestId), { code: 'NOT_FOUND' });
      }
      const done = await writer.attach(cmd, body);
      assert.equal(done.seq, accepted.seq + 1);
      await absent(qa, file.seq);
      const after = await qa.result('w');
      assert.deepEqual(
        after.artifacts.map((f) => f.seq),
        [done.seq],
      );
      assert.equal(after.accepted, false);
      assert.equal(after.passing, 0);
      assert.deepEqual(decodeArtifact(await qa.artifact('w', done.seq)), bytes);
      assert.deepEqual((await qa.edition('w', accepted.seq)).content, manifest);
      await assert.rejects(
        writer.attach({ ...cmd, requestId: newId(), expected: done.seq }, body),
        { code: 'SAME_CONTENT' },
      );
      if (!pg) {
        const image = await snapshot({ state });
        inspectSnapshot(image);
        assert.equal(image.tables.cx_candidates.length, 2);
        assert.equal(image.tables.cx_files.length, 1);
        const dir = temp(t),
          path = join(dir, 'saved');
        const saved = await backup({ state }, path);
        assert.equal((await restore(path, saved.sha256, join(dir, 'recovered'))).verified, true);
      }
    },
  );
}
