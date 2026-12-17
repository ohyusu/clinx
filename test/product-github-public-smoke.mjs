// Explicit manual public-source smoke; never part of the offline test suite.
// Run only with a reviewed public github.com issue URL.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture } from './helpers.mjs';
import { captureGithubIssue } from '../dist/github-business-source.js';
import {
  materialReferencePath,
  previewMaterialAdoption,
  decideProductMaterial,
} from '../dist/product-materials.js';
import { inspectMaterials } from '../dist/materials.js';
import { openWorkspace } from '../dist/workspace.js';
import { readTaskDefinition } from '../dist/task.js';
import { sha256 } from '../dist/files.js';

if (!process.argv[2]) throw new Error('Pass the explicitly reviewed public GitHub issue URL');
const root = await realpath(await fixture());
const evidence = await mkdtemp(join(tmpdir(), 'clinx-public-source-smoke-'));
const reportPath = join(evidence, 'report.json');
const startedAt = new Date().toISOString();
const report = {
  version: 1,
  sourceUrl: process.argv[2],
  startedAt,
  networkRequests: [],
  executed: false,
};
try {
  const snapshot = await captureGithubIssue(
    root,
    {
      id: randomUUID(),
      taskId: 'change',
      url: process.argv[2],
    },
    {
      fetch: async (url, options) => {
        const headers = new Headers(options.headers);
        assert.equal(headers.has('authorization'), false);
        assert.equal(headers.has('cookie'), false);
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        const observation = {
          url,
          startedAt: new Date().toISOString(),
          authenticated: false,
          redirects: 'error',
        };
        report.networkRequests.push(observation);
        const response = await fetch(url, options);
        Object.assign(observation, {
          finishedAt: new Date().toISOString(),
          status: response.status,
          contentType: response.headers.get('content-type'),
          declaredContentLength: response.headers.get('content-length'),
        });
        return response;
      },
    },
  );
  const preview = await previewMaterialAdoption(root, 'change', snapshot.id);
  const decision = await decideProductMaterial(root, {
    id: randomUUID(),
    taskId: 'change',
    snapshotId: snapshot.id,
    decision: 'adopt',
    reason: 'Explicit public-source adapter smoke in a disposable synthetic workspace.',
    expectedPreviewDigest: preview.previewDigest,
  });
  const workspace = await openWorkspace(root);
  const task = await readTaskDefinition(workspace, 'change');
  const path = materialReferencePath(snapshot);
  const material = (await inspectMaterials(workspace, task)).documents.find(
    (item) => item.locator.path === path,
  );
  const bytes = await readFile(join(root, path));
  assert.equal(material?.state, 'local-bytes');
  assert.equal(material.sha256, sha256(bytes));
  assert.ok(
    task.context.some(
      (item) => item.path === path && item.role === 'requirement' && item.use === 'include',
    ),
  );
  assert.equal(decision.state, 'adopted');
  Object.assign(report, {
    outcome: 'passed',
    finishedAt: new Date().toISOString(),
    snapshot: {
      id: snapshot.id,
      capturedAt: snapshot.createdAt,
      sourceUpdatedAt: snapshot.origin.updatedAt,
      sourceState: snapshot.origin.state,
      bodyBytes: Buffer.byteLength(snapshot.content),
      contentDigest: snapshot.contentDigest,
      archivedMaterialBytes: bytes.length,
      archivedMaterialSha256: sha256(bytes),
    },
    adoption: {
      state: decision.state,
      revision: decision.revision,
      taskContextContainsExactSnapshot: true,
    },
    inspection: {
      state: material.state,
      sha256: material.sha256,
      role: 'requirement',
      linkedRemoteSourcesRead: false,
    },
  });
} catch (error) {
  Object.assign(report, {
    outcome: 'blocked-or-failed',
    finishedAt: new Date().toISOString(),
    issue: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
} finally {
  await rm(root, { recursive: true, force: true });
  report.syntheticWorkspaceRemoved = true;
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ ...report, reportPath }, null, 2));
}
