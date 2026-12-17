import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, sha256 } from '../dist/files.js';
import { initTeamStore, addTeamMember, getTeamEvent } from '../dist/team-store.js';
import {
  createProductProject,
  assignProductWork,
  readProductProject,
} from '../dist/product-catalog.js';
import { startTeamServer } from '../dist/team-server.js';
import { seedLegacyProjectRequirement } from './team-project-membership-fixture.mjs';

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'clinx-team-project-membership-'));
  let server;
  t.after(async () => {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  });
  const workspace = await initTeamStore(root, { name: 'Project membership regression team' });
  const author = await addTeamMember(root, {
    id: 'author',
    name: 'Author',
    role: 'contributor',
  });
  const maintainer = await addTeamMember(root, {
    id: 'maintainer',
    name: 'Maintainer',
    role: 'maintainer',
  });
  const viewer = await addTeamMember(root, { id: 'viewer', name: 'Viewer', role: 'viewer' });
  const access = { mode: 'team', credential: maintainer.credential, space: workspace.id };
  const projects = [];
  for (const name of ['Original project', 'Current project'])
    projects.push(
      (await createProductProject(root, { requestId: randomUUID(), project: { name } }, access))
        .project,
    );
  server = await startTeamServer(root, { port: 0 });
  return { root, server, author, viewer, access, projects };
}

async function call(fixture, path, value, credential = fixture.author.credential) {
  const response = await fetch(fixture.server.origin + path, {
    method: value === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + credential,
      Origin: fixture.server.origin,
      ...(value === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
    signal: AbortSignal.timeout(7000),
  });
  return { status: response.status, data: await response.json() };
}

for (const segmented of [false, true]) {
  test(
    'editing a historical project field preserves history and catalog membership in ' +
      (segmented ? 'segmented' : 'ordinary') +
      ' records',
    async (t) => {
      const fixture = await setup(t);
      const { root, author, viewer, access, projects } = fixture;
      const legacy = await seedLegacyProjectRequirement(root, author.credential, projects[0].id, {
        segmented,
      });
      const path = '/api/team/requirements/' + legacy.id;
      const observed = await call(fixture, path);
      assert.equal(observed.status, 200);
      assert.equal(observed.data.requirement.projectId, projects[0].id);
      const oldDigests = await Promise.all(
        legacy.events.map(async (event) => {
          const result = await getTeamEvent(root, author.credential, legacy.id, event.id);
          return result.digest;
        }),
      );
      for (const [endpoint, input, receipt] of [
        ['/api/team/requirements', legacy.create, legacy.receipts[0]],
        [path + '/revisions', legacy.revision, legacy.receipts[1]],
      ]) {
        const replay = await call(fixture, endpoint, input);
        assert.equal(replay.status, 200);
        assert.equal(replay.data.replayed, true);
        assert.deepEqual(replay.data.receipt, receipt);
      }
      assert.deepEqual(await readFile(legacy.path), legacy.bytes);

      const assigned = await assignProductWork(
        root,
        {
          requestId: randomUUID(),
          projectId: projects[0].id,
          workId: legacy.id,
          expectedRevision: projects[0].revision,
        },
        access,
      );
      await assignProductWork(
        root,
        {
          requestId: randomUUID(),
          projectId: projects[1].id,
          workId: legacy.id,
          expectedRevision: projects[1].revision,
          previousProjectId: projects[0].id,
          expectedPreviousRevision: assigned.project.revision,
        },
        access,
      );
      assert.deepEqual(await readFile(legacy.path), legacy.bytes);
      for (const [project, ids] of [
        [projects[0], []],
        [projects[1], [legacy.id]],
      ]) {
        const work = await call(fixture, '/api/team/work?project=' + project.id);
        assert.equal(work.status, 200);
        assert.deepEqual(
          work.data.items.map((item) => item.requirement.id),
          ids,
        );
      }

      const content = {
        title: '继续编辑已移动的需求',
        outcome: '当前正文与新事件一致，项目归属不受正文影响。',
        acceptance: legacy.revision.content.acceptance,
      };
      const invalid = await call(fixture, path + '/revisions', {
        requestId: randomUUID(),
        expectedRevision: 2,
        content: { ...content, projectId: projects[0].id },
        reason: 'Cannot change membership through requirement content.',
      });
      assert.equal(invalid.status, 400);
      assert.equal(invalid.data.error.code, 'invalid_request');
      assert.match(invalid.data.error.message, /product catalog/);
      assert.deepEqual(await readFile(legacy.path), legacy.bytes);

      const input = {
        requestId: randomUUID(),
        expectedRevision: 2,
        content,
        reason: 'Edit content after moving to another project.',
      };
      const forbidden = await call(fixture, path + '/revisions', input, viewer.credential);
      assert.equal(forbidden.status, 403);
      const revised = await call(fixture, path + '/revisions', input);
      assert.equal(revised.status, 200);
      assert.equal(revised.data.replayed, false);
      assert.equal(revised.data.receipt.revision, 3);
      const current = await call(fixture, path);
      assert.equal(current.status, 200);
      assert.equal(Object.hasOwn(current.data.requirement, 'projectId'), false);
      const {
        id: _id,
        revision: _revision,
        contentRevision: _contentRevision,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        ...currentContent
      } = current.data.requirement;
      assert.deepEqual(currentContent, content);
      const latest = await getTeamEvent(root, author.credential, legacy.id, input.requestId);
      assert.deepEqual(latest.event.data.content, currentContent);
      for (const [index, event] of legacy.events.entries()) {
        const historical = await getTeamEvent(root, author.credential, legacy.id, event.id);
        assert.equal(historical.digest, oldDigests[index]);
        assert.deepEqual(historical.event.data, event.data);
      }
      const saved = JSON.parse(await readFile(legacy.path, 'utf8'));
      if (legacy.history) {
        const originalBytes = await readFile(legacy.history.path);
        assert.deepEqual(originalBytes, legacy.history.bytes);
        assert.equal(sha256(originalBytes), legacy.history.reference.hash);
        const appended = JSON.parse(
          await readFile(
            join(root, 'requirements', '.segments', legacy.id, saved.history.hash + '.json'),
            'utf8',
          ),
        );
        assert.deepEqual(appended.previous, legacy.history.reference);
        assert.equal(appended.events.length, 1);
        assert.deepEqual(appended.events[0].data.content, currentContent);
      } else {
        // Inline records pass through the strict schema; event identity uses canonical bytes.
        assert.equal(canonical(saved.events.slice(0, 2)), canonical(legacy.events));
        assert.deepEqual(saved.receipts.slice(0, 2), legacy.receipts);
      }
      const after = await readFile(legacy.path);
      for (const [endpoint, request, receipt] of [
        ['/api/team/requirements', legacy.create, legacy.receipts[0]],
        [path + '/revisions', legacy.revision, legacy.receipts[1]],
        [path + '/revisions', input, revised.data.receipt],
      ]) {
        const replay = await call(fixture, endpoint, request);
        assert.equal(replay.status, 200);
        assert.equal(replay.data.replayed, true);
        assert.deepEqual(replay.data.receipt, receipt);
      }
      assert.deepEqual(await readFile(legacy.path), after);
      assert.deepEqual((await readProductProject(root, projects[0].id, access)).workIds, []);
      assert.deepEqual((await readProductProject(root, projects[1].id, access)).workIds, [
        legacy.id,
      ]);
    },
  );
}

test('new requirements reject embedded membership and use the catalog assignment receipt', async (t) => {
  const fixture = await setup(t);
  const { root, projects, access } = fixture;
  const requirement = {
    id: 'new-project-requirement',
    title: 'A requirement with one membership source',
    outcome: 'Project assignment is confirmed separately from content.',
    acceptance: [],
  };
  const rejected = await call(fixture, '/api/team/requirements', {
    requestId: randomUUID(),
    requirement: { ...requirement, projectId: projects[0].id },
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.data.error.code, 'invalid_request');
  assert.match(rejected.data.error.message, /product catalog/);
  await assert.rejects(stat(join(root, 'requirements', requirement.id + '.json')), {
    code: 'ENOENT',
  });

  const input = { requestId: randomUUID(), requirement };
  const created = await call(fixture, '/api/team/requirements', input);
  assert.equal(created.status, 200);
  const assigned = await call(fixture, '/api/product/assignments', {
    requestId: randomUUID(),
    projectId: projects[1].id,
    workId: requirement.id,
    creationRequestId: input.requestId,
  });
  assert.equal(assigned.status, 200);
  assert.deepEqual(assigned.data.project.workIds, [requirement.id]);
  const read = await call(fixture, '/api/team/requirements/' + requirement.id);
  assert.equal(read.status, 200);
  assert.equal(Object.hasOwn(read.data.requirement, 'projectId'), false);
  assert.deepEqual((await readProductProject(root, projects[0].id, access)).workIds, []);
  assert.deepEqual((await readProductProject(root, projects[1].id, access)).workIds, [
    requirement.id,
  ]);
});
