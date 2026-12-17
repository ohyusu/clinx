import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
  lstat,
} from 'node:fs/promises';
import { createServer } from 'node:net';
// A short fixture path also fits the Unix-domain socket length on macOS.
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import pg from 'pg';
import {
  initTeamPostgresStore,
  attachTeamPostgresStore,
  addTeamMember,
  listTeamMembers,
} from '../dist/team-store.js';
import {
  closeTeamPostgresPools,
  selectedTeamPostgres,
  snapshotPostgresTeam,
} from '../dist/team-postgres.js';
import { createTeamBackup, verifyTeamBackup, restoreTeamBackup } from '../dist/team-backup.js';
import { canonical, sha256 } from '../dist/files.js';

const enabled = process.env.CLINX_TEST_POSTGRES === '1';
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
    ...options,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
async function freePort() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
async function startNode(args, env) {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout });
  const exited = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', (data) => (stderr += String(data).slice(0, 4096)));
  const first = await Promise.race([
    once(lines, 'line').then(([line]) => line),
    exited.then(() => {
      throw Error('Fixture child exited before ready: ' + stderr);
    }),
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(Error('Fixture child readiness timeout')), 30000);
      timer.unref();
    }),
  ]).catch((error) => {
    child.kill('SIGKILL');
    throw error;
  });
  return {
    child,
    first,
    async stop(signal = 'SIGTERM') {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      await exited;
      lines.close();
    },
  };
}
async function startService(root, env) {
  const source = `
    import { startTeamServer } from ${JSON.stringify(new URL('../dist/team-server.js', import.meta.url).href)};
    import { closeTeamPostgresPools } from ${JSON.stringify(new URL('../dist/team-postgres.js', import.meta.url).href)};
    const s=await startTeamServer(process.argv[1]);console.log(s.origin);
    process.once('SIGTERM',async()=>{await s.close();await closeTeamPostgresPools();process.exit(0);});
  `;
  const node = await startNode(['--input-type=module', '-e', source, root], env);
  return { ...node, origin: node.first };
}
async function request(
  server,
  token,
  path,
  body,
  method = body === undefined ? 'GET' : 'POST',
  headers = {},
) {
  const response = await fetch(server.origin + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      Origin: server.origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: Buffer.isBuffer(body) ? body : JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  return {
    status: response.status,
    body: response.headers.get('content-type')?.includes('application/json')
      ? await response.json()
      : Buffer.from(await response.arrayBuffer()),
  };
}
async function ok(server, token, path, body, method, headers) {
  const result = await request(server, token, path, body, method, headers);
  assert.ok([200, 201].includes(result.status), JSON.stringify(result));
  return result.body;
}
const requirement = (id = 'shared-work') => ({
  requestId: randomUUID(),
  requirement: {
    id,
    title: 'Shared engineering work',
    outcome: 'A reviewed change',
    acceptance: [],
  },
});

/** The fixture owns its PostgreSQL cluster and secrets. It never uses a
 * pre-existing database URL, performs remote DDL, or changes user data. */
test(
  'real PostgreSQL authority across two service processes, rollback, recovery, ACL, catalog, artifacts and backup',
  { skip: !enabled, timeout: 180000 },
  async (t) => {
    const base = await realpath(await mkdtemp('/tmp/cx-pg-team-'));
    const data = join(base, 'pg'),
      socket = join(base, 'socket'),
      pwfile = join(base, 'password'),
      password = randomBytes(24).toString('hex');
    const previous = process.env.CLINX_TEAM_DATABASE_URL,
      services = [];
    let started = false,
      client;
    try {
      await mkdir(socket, { mode: 0o700 });
      await writeFile(pwfile, password + '\n', { mode: 0o600 });
      const port = await freePort();
      run('initdb', [
        '-D',
        data,
        '--auth=scram-sha-256',
        '--username=clinx_fixture',
        '--pwfile=' + pwfile,
        '--no-locale',
        '--encoding=UTF8',
      ]);
      await rm(pwfile);
      try {
        run('pg_ctl', [
          '-D',
          data,
          '-l',
          join(base, 'postgres.log'),
          '-o',
          '-h 127.0.0.1 -p ' + port + ' -k ' + socket + ' -c fsync=on -c synchronous_commit=on',
          '-w',
          'start',
        ]);
      } catch (error) {
        t.diagnostic((await readFile(join(base, 'postgres.log'), 'utf8')).slice(-4096));
        throw error;
      }
      started = true;
      const url =
        'postgresql://clinx_fixture:' +
        password +
        '@127.0.0.1:' +
        port +
        '/postgres?sslmode=disable';
      process.env.CLINX_TEAM_DATABASE_URL = url;
      const env = { ...process.env, CLINX_TEAM_DATABASE_URL: url };
      const rootA = join(base, 'service-a'),
        rootB = join(base, 'service-b'),
        teamId = randomUUID();
      const name = join(base, 'team-input.json');
      await writeFile(name, JSON.stringify({ name: 'Original shared team' }));
      const bin = new URL('../bin/clinx.mjs', import.meta.url).pathname;
      const cli = (root, ...args) =>
        JSON.parse(run(process.execPath, [bin, '--json', '--root', root, ...args], { env }));
      assert.equal(
        cli(rootA, 'team', 'database-init', '--record', teamId, '--file', name).id,
        teamId,
      );
      assert.equal(cli(rootB, 'team', 'database-attach', '--record', teamId).id, teamId);
      const admin = await addTeamMember(rootA, {
        id: 'owner',
        name: 'Fixture owner',
        role: 'maintainer',
      });
      const contributor = await addTeamMember(rootA, {
        id: 'author',
        name: 'Fixture author',
        role: 'contributor',
      });
      const reviewer = await addTeamMember(rootB, {
        id: 'reviewer',
        name: 'Fixture reviewer',
        role: 'reviewer',
      });
      const viewer = await addTeamMember(rootB, {
        id: 'viewer',
        name: 'Fixture viewer',
        role: 'viewer',
      });
      const a = await startService(rootA, env),
        b = await startService(rootB, env);
      services.push(a, b);
      const auth = admin.credential,
        write = contributor.credential,
        read = viewer.credential;
      const path = '/api/team/requirements/shared-work';
      const original = requirement();
      const same = await Promise.all([
        ok(a, write, '/api/team/requirements', original),
        ok(b, write, '/api/team/requirements', original),
      ]);
      assert.equal(same.filter((item) => item.replayed).length, 1);
      assert.deepEqual(same[0].receipt, same[1].receipt);
      assert.equal(
        (
          await request(b, write, '/api/team/requirements', {
            ...original,
            requirement: { ...original.requirement, title: 'Changed request' },
          })
        ).status,
        409,
      );
      const candidate = {
        requestId: randomUUID(),
        expectedRevision: 1,
        candidate: {
          id: 'candidate-a',
          requirementRevision: 1,
          sourceRevision: 'fixture-source',
          artifactRevision: 'fixture-build',
          url: 'https://example.invalid/result',
          summary: 'Explicit member observation',
          sha256: 'b'.repeat(64),
        },
      };
      await ok(a, write, path + '/candidates', candidate);
      const detail = await ok(b, read, path + '/events?kind=candidate');
      const ref = { id: detail.items[0].data.id, digest: detail.items[0].data.digest };
      const decision = {
        requestId: randomUUID(),
        expectedRevision: 2,
        decision: {
          kind: 'candidate',
          requirementRevision: 1,
          candidate: ref,
          verdict: 'accepted',
          reason: 'Reviewed the exact fixture result',
        },
      };
      assert.equal((await request(a, write, path + '/decisions', decision)).status, 403);
      await ok(b, reviewer.credential, path + '/decisions', decision);
      const contenders = ['First reviewed revision', 'Second reviewed revision'].map((title) => ({
        requestId: randomUUID(),
        expectedRevision: 3,
        content: { title, outcome: 'Updated reviewed scope', acceptance: [] },
        reason: 'Explicit fixture revision',
      }));
      const competed = await Promise.all([
        request(a, write, path + '/revisions', contenders[0]),
        request(b, write, path + '/revisions', contenders[1]),
      ]);
      assert.deepEqual(competed.map((result) => result.status).sort(), [200, 409]);
      const winner = competed.findIndex((result) => result.status === 200);
      assert.equal((await ok(b, read, path)).requirement.title, contenders[winner].content.title);
      assert.equal(
        (await request(a, read, path + '/requests/' + contenders[1 - winner].requestId)).status,
        404,
      );
      const ws = {
        requestId: randomUUID(),
        expectedRevision: 1,
        changes: { description: 'Shared database collaboration' },
      };
      await ok(a, auth, '/api/team/workspace', ws, 'PATCH');
      assert.equal((await ok(b, auth, '/api/team/workspace', ws, 'PATCH')).replayed, true);
      assert.equal(
        (await ok(b, read, '/api/team/workspace')).workspace.description,
        ws.changes.description,
      );

      const p = await ok(a, auth, '/api/product/projects', {
        requestId: randomUUID(),
        project: { name: 'First project', workIds: ['shared-work'] },
      });
      const second = await ok(b, auth, '/api/product/projects', {
        requestId: randomUUID(),
        project: { name: 'Second project' },
      });
      const moved = await ok(b, auth, '/api/product/assignments', {
        requestId: randomUUID(),
        workId: 'shared-work',
        projectId: second.project.id,
        expectedRevision: second.project.revision,
        previousProjectId: p.project.id,
        expectedPreviousRevision: p.project.revision,
      });
      assert.deepEqual(moved.project.workIds, ['shared-work']);
      assert.deepEqual(moved.previousProject.workIds, []);
      assert.deepEqual(
        (await ok(a, read, '/api/product/projects/' + second.project.id)).project.workIds,
        ['shared-work'],
      );
      const resourceInput = {
        requestId: randomUUID(),
        resource: {
          type: 'knowledge',
          name: 'Shared reusable knowledge',
          content: 'Original exact knowledge',
        },
      };
      const resource = (await ok(a, auth, '/api/product/resources', resourceInput)).resource;
      const resourceDetail = await ok(b, read, '/api/product/resources/' + resource.id);
      const proposal = {
        id: randomUUID(),
        resourceId: resource.id,
        expectedRevision: resource.revision,
        expectedDigest: resourceDetail.digest,
        summary: 'Explicit improvement',
        content: 'Reviewed updated knowledge',
      };
      const contributionPath = '/api/product/resources/' + resource.id + '/contributions';
      const submitted = await ok(b, write, contributionPath, proposal);
      const accepted = await ok(a, auth, contributionPath + '/' + proposal.id + '/decision', {
        decision: 'accept',
        proposalDigest: submitted.digest,
      });
      assert.equal(accepted.state, 'accepted');
      assert.equal(
        (await ok(b, read, '/api/product/resources/' + resource.id)).resource.content,
        proposal.content,
      );

      const uploadId = randomUUID(),
        bytes = Buffer.from('exact shared artifact\n');
      const uploaded = await ok(a, write, '/api/product/artifacts/' + uploadId, bytes, 'POST', {
        'Content-Type': 'application/octet-stream',
        'X-Clinx-File-Name': 'fixture.txt',
        'X-Clinx-Media-Type': 'text/plain',
      });
      assert.equal(uploaded.artifact.sha256, sha256(bytes));
      assert.deepEqual(await ok(b, read, '/api/product/artifacts/' + uploadId + '/content'), bytes);
      assert.equal(
        (
          await ok(b, write, '/api/product/artifacts/' + uploadId, bytes, 'POST', {
            'Content-Type': 'application/octet-stream',
            'X-Clinx-File-Name': 'fixture.txt',
            'X-Clinx-Media-Type': 'text/plain',
          })
        ).replayed,
        true,
      );

      client = new pg.Client({ connectionString: url });
      await client.connect();

      // Root validation must happen before either a DB commit or a local binding write.
      const target = join(base, 'unused-directory'),
        alias = join(base, 'linked-root'),
        unusedId = randomUUID();
      await mkdir(target, { mode: 0o700 });
      await symlink(target, alias, 'dir');
      await assert.rejects(initTeamPostgresStore(alias, unusedId, { name: 'Unused' }), {
        code: 'invalid_store',
      });
      await assert.rejects(attachTeamPostgresStore(alias, teamId), { code: 'invalid_store' });
      assert.deepEqual(await readdir(target), []);
      const unexpected = await client.query('SELECT id FROM clinx_team_v1.workspaces WHERE id=$1', [
        unusedId,
      ]);
      assert.equal(unexpected.rowCount, 0);

      // Force failure after the real resource request insert but before head update.
      await client.query(`CREATE FUNCTION clinx_team_v1.fixture_reject_index() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.record_key LIKE '%/index.json' THEN RAISE EXCEPTION 'fixture rollback'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fixture_reject_index BEFORE INSERT OR UPDATE ON clinx_team_v1.records FOR EACH ROW EXECUTE FUNCTION clinx_team_v1.fixture_reject_index();`);
      const failing = {
        requestId: randomUUID(),
        resource: {
          type: 'knowledge',
          name: 'Atomic rollback fixture',
          content: 'No partial receipt',
        },
      };
      try {
        const rejected = await request(a, auth, '/api/product/resources', failing);
        assert.equal(rejected.status, 503);
        const rows = await client.query(
          'SELECT record_key FROM clinx_team_v1.records WHERE workspace_id=$1 AND record_key LIKE $2',
          [teamId, '%/' + failing.requestId + '.json'],
        );
        assert.equal(rows.rowCount, 0, 'request insertion rolled back with index');
      } finally {
        await client.query(
          'DROP TRIGGER fixture_reject_index ON clinx_team_v1.records; DROP FUNCTION clinx_team_v1.fixture_reject_index();',
        );
      }
      const retried = await ok(b, auth, '/api/product/resources', failing);
      assert.equal((await ok(a, auth, '/api/product/resources', failing)).replayed, true);
      assert.equal(retried.resource.revision, 1);

      // Interrupt an actual independent process after the real domain mutation
      // returns inside its open DB transaction, before COMMIT can be issued.
      const crashInput = requirement('crash-work');
      const script = `
      import { selectedTeamPostgres, withTeamPostgres } from ${JSON.stringify(new URL('../dist/team-postgres.js', import.meta.url).href)};
      import { createTeamRequirement } from ${JSON.stringify(new URL('../dist/team-store.js', import.meta.url).href)};
      const [root,input]=process.argv.slice(1);
      await withTeamPostgres(root,await selectedTeamPostgres(root),async()=>{
        await createTeamRequirement(root,process.env.CX_FIXTURE_MEMBER,JSON.parse(input));
        console.log('before-commit');
        await new Promise(()=>setInterval(()=>{},1000));
      });
    `;
      const interrupted = await startNode(
        ['--input-type=module', '-e', script, rootB, JSON.stringify(crashInput)],
        { ...env, CX_FIXTURE_MEMBER: write },
      );
      services.push(interrupted);
      assert.equal(interrupted.first, 'before-commit');
      assert.equal((await request(a, read, '/api/team/requirements/crash-work')).status, 404);
      await interrupted.stop('SIGKILL');
      services.pop();
      assert.equal((await ok(a, write, '/api/team/requirements', crashInput)).replayed, false);
      assert.equal((await ok(b, write, '/api/team/requirements', crashInput)).replayed, true);

      await ok(b, auth, '/api/team/members/author/revoke', { expectedCredentialVersion: 1 });
      assert.equal((await request(a, write, '/api/team/me')).status, 401);
      assert.equal(
        (await request(a, write, '/api/team/requirements', requirement('revoked-write'))).status,
        401,
      );
      const otherRoot = join(base, 'other-team');
      const otherId = randomUUID();
      await initTeamPostgresStore(otherRoot, otherId, { name: 'Isolated team' });
      const other = await addTeamMember(otherRoot, {
        id: 'other',
        name: 'Other owner',
        role: 'maintainer',
      });
      const c = await startService(otherRoot, env);
      services.push(c);
      assert.equal((await request(c, read, '/api/team/me')).status, 401);
      assert.equal((await request(c, other.credential, path)).status, 404);
      assert.equal(
        (await request(c, other.credential, '/api/product/resources/' + resource.id)).status,
        404,
      );
      // Seed the isolated team's inventory in bulk to avoid thousands of full scans.
      const seed = requirement('seed-work');
      await ok(c, other.credential, '/api/team/requirements', seed);
      const template = await client.query(
        "SELECT body FROM clinx_team_v1.records WHERE workspace_id=$1 AND record_key='requirements/seed-work.json'",
        [otherId],
      );
      const row = JSON.parse(template.rows[0].body.toString('utf8'));
      const bodies = Array.from({ length: 4094 }, (_, i) => {
        const id = 'seed-' + i;
        row.requirement.id = row.receipts[0].requirementId = id;
        const input = { ...seed, requirement: { ...seed.requirement, id } };
        row.receipts[0].inputDigest = sha256(
          canonical({ operation: 'created', requirementId: id, input }),
        );
        return JSON.stringify(row);
      });
      await client.query(
        `INSERT INTO clinx_team_v1.records(workspace_id,record_key,body,digest)
         SELECT $1, 'requirements/' || (item::jsonb->'requirement'->>'id') || '.json',
                convert_to(item,'UTF8'), encode(sha256(convert_to(item,'UTF8')),'hex')
         FROM unnest($2::text[]) AS item`,
        [otherId, bodies],
      );
      const last = requirement('last-slot');
      assert.equal((await ok(c, other.credential, '/api/team/requirements', last)).replayed, false);
      assert.equal(
        (await request(c, other.credential, '/api/team/requirements', requirement('overflow')))
          .status,
        413,
      );
      assert.equal((await ok(c, other.credential, '/api/team/requirements', last)).replayed, true);
      const page = await ok(c, other.credential, '/api/team/requirements?limit=2');
      assert.deepEqual(
        page.items.map((item) => item.id),
        ['last-slot', 'seed-0'],
      );
      const binding = await selectedTeamPostgres(rootA);
      assert.deepEqual(binding, await selectedTeamPostgres(rootB));
      // Running services must never follow a changed or removed authority marker.
      const markerB = join(rootB, 'team-postgres.json');
      const originalMarker = await readFile(markerB);
      try {
        await writeFile(markerB, await readFile(join(otherRoot, 'team-postgres.json')));
        assert.equal((await request(b, other.credential, '/api/team/me')).status, 500);
        await rm(markerB);
        assert.equal((await request(b, read, path)).status, 500);
        assert.equal((await request(a, read, path)).status, 200);
      } finally {
        await writeFile(markerB, originalMarker, { mode: 0o600 });
      }
      assert.equal((await request(b, read, path)).status, 200);
      for (const root of [rootA, rootB, otherRoot]) {
        assert.deepEqual((await readdir(root)).sort(), ['.clinx', 'team-postgres.json']);
        assert.deepEqual(await readdir(join(root, '.clinx')), []);
        assert.ok(!(await readFile(join(root, 'team-postgres.json'), 'utf8')).includes(password));
      }

      const originalSnapshot = await snapshotPostgresTeam(rootA, binding);
      const backup = join(base, 'backup'),
        backed = await createTeamBackup(rootA, backup);
      assert.equal((await verifyTeamBackup(backup)).digest, backed.digest);
      assert.equal(backed.files, originalSnapshot.size);
      await assert.rejects(
        restoreTeamBackup(backup, join(base, 'conflicting-restore'), backed.digest, {
          postgres: true,
        }),
        (error) => error.code === 'conflict',
      );
      await client.query('CREATE DATABASE clinx_fixture_restore');
      process.env.CLINX_TEAM_DATABASE_URL = url.replace('/postgres?', '/clinx_fixture_restore?');
      const restore = join(base, 'restored-service');
      await restoreTeamBackup(backup, restore, backed.digest, { postgres: true });
      const restoredBinding = await selectedTeamPostgres(restore);
      assert.notEqual(restoredBinding.authorityId, binding.authorityId);
      assert.deepEqual(await snapshotPostgresTeam(restore, restoredBinding), originalSnapshot);
      await assert.rejects(listTeamMembers(rootA), (error) => error.code === 'invalid_store');
      assert.equal(
        (await listTeamMembers(restore)).find((member) => member.id === 'author').status,
        'revoked',
      );
      // No plaintext member token is in DB records, binding or backup.
      for (const body of originalSnapshot.values())
        for (const token of [auth, write, reviewer.credential, read])
          assert.ok(!body.includes(token));
      process.env.CLINX_TEAM_DATABASE_URL =
        'postgresql://clinx_fixture@remote.invalid/postgres?sslmode=disable';
      await assert.rejects(
        listTeamMembers(rootA),
        (error) => error.code === 'invalid_database_configuration',
      );
      delete process.env.CLINX_TEAM_DATABASE_URL;
      await assert.rejects(
        listTeamMembers(rootA),
        (error) => error.code === 'database_unavailable',
      );
      await assert.rejects(lstat(join(rootA, 'team.json')), { code: 'ENOENT' });
      t.diagnostic(
        'Two independent service processes, 2 isolated team workspaces, exact DB rollback/retry and verified restore; PostgreSQL local fixture only.',
      );
    } finally {
      await Promise.allSettled(services.reverse().map((service) => service.stop()));
      await client?.end();
      await closeTeamPostgresPools();
      if (previous === undefined) delete process.env.CLINX_TEAM_DATABASE_URL;
      else process.env.CLINX_TEAM_DATABASE_URL = previous;
      if (started) run('pg_ctl', ['-D', data, '-w', '-m', 'fast', 'stop']);
      await rm(base, { recursive: true, force: true });
    }
  },
);
