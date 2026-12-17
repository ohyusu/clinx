import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rm, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture, json } from './helpers.mjs';
import { listHostSessions } from '../dist/host-sessions.js';
import { startReview } from '../dist/review.js';

async function setup(t) {
  const root = await realpath(await fixture()),
    sdk = join(root, 'explicit-sdk');
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(sdk, { mode: 0o700 });
  await json(join(sdk, 'package.json'), {
    name: '@anthropic-ai/claude-agent-sdk',
    version: '0.3.337',
    exports: { '.': { default: './sdk.mjs' } },
  });
  const ids = Array.from({ length: 28 }, () => randomUUID());
  const rows = ids.map((sessionId, i) => ({
    sessionId,
    cwd: root,
    lastModified: 1790000000000 - i,
    customTitle: i === 0 ? 'Reviewed title' : undefined,
    summary: 'PRIVATE_FIRST_PROMPT',
    firstPrompt: 'PRIVATE_FIRST_PROMPT',
    archived: i === 1,
  }));
  rows[2].cwd = '/outside';
  delete rows[3].cwd;
  await writeFile(
    join(sdk, 'sdk.mjs'),
    `export async function listSessions(options){if(JSON.stringify(options)!==JSON.stringify({dir:${JSON.stringify(root)},limit:26,offset:options.offset,includeWorktrees:false,includeProgrammatic:false}))throw Error('unexpected metadata request');if(process.env.ANTHROPIC_API_KEY||process.env.OPENAI_API_KEY||process.env.NODE_OPTIONS)throw Error('inherited credential or runtime option');return ${JSON.stringify(rows)}.slice(options.offset,options.offset+options.limit)}`,
  );
  return { root, sdk, ids };
}
test('Claude metadata requires an explicit SDK, projects only exact directory identities and preserves bounded cursor scope', async (t) => {
  const f = await setup(t);
  await assert.rejects(
    listHostSessions(f.root, 'change', { host: 'claude' }),
    /explicitly selected trusted/,
  );
  const first = await listHostSessions(f.root, 'change', { host: 'claude' }, { claudeSdk: f.sdk });
  assert.equal(first.host, 'claude');
  assert.equal(first.sessions.length, 23);
  assert.equal(first.sessions[0].id, f.ids[0]);
  assert.equal(first.sessions[0].title, 'Reviewed title');
  assert.equal(first.sessions[0].status, 'activity-unknown');
  assert.equal(first.sessions[1].status, 'archived');
  assert.equal(first.sessions[1].selectable, false);
  assert.equal(JSON.stringify(first).includes('PRIVATE_FIRST_PROMPT'), false);
  assert.ok(first.nextCursor);
  const second = await listHostSessions(
    f.root,
    'change',
    { host: 'claude', cursor: first.nextCursor },
    { claudeSdk: f.sdk },
  );
  assert.deepEqual(
    second.sessions.map((row) => row.id),
    f.ids.slice(25),
  );
  assert.equal(second.nextCursor, null);
  await assert.rejects(
    listHostSessions(f.root, 'change', { host: 'claude', cursor: 'invalid' }, { claudeSdk: f.sdk }),
    /Invalid Claude metadata cursor/,
  );
  const taskPath = join(f.root, 'clinx/tasks/change/contract.json'),
    task = JSON.parse(await readFile(taskPath, 'utf8'));
  await json(taskPath, { ...task, title: 'Different reviewed task' });
  await assert.rejects(
    listHostSessions(
      f.root,
      'change',
      { host: 'claude', cursor: first.nextCursor },
      { claudeSdk: f.sdk },
    ),
    /another directory, task or SDK/,
  );
  assert.ok(!(await readdir(f.root)).includes('.clinx'));
});
test('Claude SDK schema, duplicates and changed task bindings fail closed', async (t) => {
  const f = await setup(t),
    entry = join(f.sdk, 'sdk.mjs');
  await assert.rejects(
    listHostSessions(f.root, 'change', { host: 'claude' }, { claudeSdk: 'relative-sdk' }),
    /absolute/,
  );
  const row = { sessionId: f.ids[0], cwd: f.root, lastModified: 1790000000000 };
  await writeFile(entry, 'export const listSessions=async()=>' + JSON.stringify([row, row]));
  await assert.rejects(
    listHostSessions(f.root, 'change', { host: 'claude' }, { claudeSdk: f.sdk }),
    /duplicate/,
  );
  await writeFile(entry, 'export const listSessions=async()=>[{lastModified:"not a date"}]');
  await assert.rejects(
    listHostSessions(f.root, 'change', { host: 'claude' }, { claudeSdk: f.sdk }),
  );
  const taskPath = join(f.root, 'clinx/tasks/change/contract.json');
  await writeFile(
    entry,
    `import {readFile,writeFile} from 'node:fs/promises';export async function listSessions(){const f=${JSON.stringify(taskPath)},x=JSON.parse(await readFile(f,'utf8'));x.title='Changed during metadata read';await writeFile(f,JSON.stringify(x));return []}`,
  );
  await assert.rejects(
    listHostSessions(f.root, 'change', { host: 'claude' }, { claudeSdk: f.sdk }),
    /changed during session discovery/,
  );
});
test('browser Claude discovery is opt-in, authenticated and cannot select arbitrary SDK paths', async (t) => {
  const f = await setup(t);
  const call = async (options, run) => {
    const server = await startReview(f.root, 'change', options);
    const token = new URLSearchParams(new URL(server.url).hash.slice(1)).get('token');
    const headers = {
      Authorization: 'Bearer ' + token,
      Origin: server.origin,
      'Content-Type': 'application/json',
    };
    try {
      await run(server, headers);
    } finally {
      await server.stop();
    }
  };
  await call({ claudeSdk: f.sdk }, async (server, headers) => {
    const caps = await fetch(server.origin + '/api/host-sessions', { headers });
    assert.equal((await caps.json()).claudeReadAvailable, false);
    assert.equal(
      (
        await fetch(server.origin + '/api/host-sessions', {
          method: 'POST',
          headers,
          body: JSON.stringify({ host: 'claude' }),
        })
      ).status,
      403,
    );
  });
  await call({ allowHostRead: true, claudeSdk: f.sdk }, async (server, headers) => {
    const caps = await fetch(server.origin + '/api/host-sessions', { headers });
    assert.equal((await caps.json()).claudeReadAvailable, true);
    assert.equal(
      (
        await fetch(server.origin + '/api/host-sessions', {
          method: 'POST',
          headers: { ...headers, Origin: 'https://example.invalid' },
          body: JSON.stringify({ host: 'claude' }),
        })
      ).status,
      403,
    );
    const response = await fetch(server.origin + '/api/host-sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ host: 'claude' }),
    });
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(page.sessions[0].id, f.ids[0]);
    assert.equal(JSON.stringify(page).includes(f.sdk), false);
    const rejected = await fetch(server.origin + '/api/host-sessions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ host: 'claude', claudeSdk: '/unreviewed' }),
    });
    assert.equal(rejected.status, 400);
  });
});
