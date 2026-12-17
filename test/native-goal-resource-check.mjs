// Opt-in real Codex App Server + local Responses fixture. No real model,
// inherited credentials, external tools, or existing user workspace.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, inflateSync, brotliDecompressSync, zstdDecompressSync } from 'node:zlib';
import { config, contract } from './helpers.mjs';

const [, , output, distribution = fileURLToPath(new URL('../', import.meta.url)), mode] =
  process.argv;
if (!output)
  throw new Error('Pass dedicated evidence directory and optionally installed package root.');
await mkdir(output, { recursive: true, mode: 0o700 });
const artifacts = await realpath(output),
  packageRoot = await realpath(distribution);
if (mode !== '--isolated') {
  const home = await mkdtemp(join(artifacts, 'isolated-home-'));
  await mkdir(join(home, '.codex'), { mode: 0o700 });
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), artifacts, packageRoot, '--isolated'],
    {
      cwd: artifacts,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        TMPDIR: tmpdir(),
        LANG: 'en_US.UTF-8',
      },
    },
  );
  process.exitCode = await new Promise((res, rej) => {
    child.once('error', rej);
    child.once('close', (code) => res(code === 0 ? 0 : 1));
  });
} else {
  assert.ok(process.env.CODEX_HOME?.startsWith(artifacts + '/isolated-home-'));
  const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
  const { startCodexHost } = await fromPackage('codex-host');
  const { startReview } = await fromPackage('review');
  const { readHostGoal, hostGoalPath } = await fromPackage('host-goal-records');
  const { createProductResource, readProductResourceDetail, updateProductResource } =
    await fromPackage('product-catalog');
  const { previewResourceCollectionUse, applyResourceCollectionUse } = await fromPackage(
    'product-resource-collections',
  );
  const { readProductMaterial, taskResourceContext } = await fromPackage('product-materials');
  const root = await realpath(await mkdtemp(join(artifacts, 'workspace-')));
  const calls = [],
    steps = [],
    cleanup = [],
    errors = [];
  let host, review, server, failure, prepared, view;
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const modules = [
    'dist/delivery-native-goal.js',
    'dist/product-materials.js',
    'dist/review-host-goals.js',
    'dist/product-resource-collections.js',
    'dist/schema.js',
  ];
  const hashes = async () =>
    Object.fromEntries(
      await Promise.all(
        modules.map(async (path) => [path, hash(await readFile(join(packageRoot, path)))]),
      ),
    );
  const before = await hashes();
  const clean = async (name, fn) => {
    try {
      await fn();
      cleanup.push({ name, passed: true });
    } catch (error) {
      cleanup.push({ name, passed: false, error: String(error) });
    }
  };
  const check = async (name, fn) => {
    await fn();
    steps.push({ name, passed: true });
    console.log('PASS ' + name);
  };
  const wait = async (fn) => {
    for (let i = 0; i < 250; i++) {
      const x = await fn();
      if (x) return x;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw Error('Timed out waiting for native evidence');
  };
  const put = async (path, text) => {
    const p = join(root, path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text, { flag: 'wx' });
  };
  const json = (path, obj) => put(path, JSON.stringify(obj, null, 2) + '\n');
  const oldMarker = 'ORIGINAL_METHOD_' + randomUUID(),
    newMarker = 'CURRENT_METHOD_' + randomUUID();
  let expectedHandoffPath, expectedHandoffDigest;
  try {
    server = createServer(async (req, res) => {
      try {
        if (
          req.method !== 'POST' ||
          req.url !== '/v1/responses' ||
          req.headers.host !== new URL(local).host
        ) {
          res.writeHead(404).end();
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 8 * 1024 * 1024) throw Error('request too large');
          chunks.push(chunk);
        }
        const raw = Buffer.concat(chunks),
          encoding = req.headers['content-encoding'],
          opts = { maxOutputLength: 8 * 1024 * 1024 };
        const bytes =
          encoding === 'gzip'
            ? gunzipSync(raw, opts)
            : encoding === 'deflate'
              ? inflateSync(raw, opts)
              : encoding === 'br'
                ? brotliDecompressSync(raw, opts)
                : encoding === 'zstd'
                  ? zstdDecompressSync(raw, opts)
                  : raw;
        const body = JSON.parse(bytes.toString('utf8'));
        const text = JSON.stringify(body.input);
        if (prepared && !expectedHandoffDigest) {
          // The real adapter publishes the original handoff before goal/set.
          // Read its immutable bytes even if auto-scheduling beats the observer.
          try {
            const relative = join(hostGoalPath('change', prepared.delivery.input.id), 'handoff.md');
            const actual = await readFile(join(root, relative));
            expectedHandoffPath = join(root, relative);
            expectedHandoffDigest = hash(actual);
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
        }
        calls.push({
          ordinal: calls.length + 1,
          requestDigest: hash(bytes),
          oldMarker: text.includes(oldMarker),
          newMarker: text.includes(newMarker),
          // JSON-escaped input string may contain quoted paths, but exact path
          // and digest remain separately observable.
          handoffPathPresent: expectedHandoffPath ? text.includes(expectedHandoffPath) : null,
          handoffDigestPresent: expectedHandoffDigest ? text.includes(expectedHandoffDigest) : null,
          authorizationPresent: Boolean(req.headers.authorization),
          inputItems: Array.isArray(body.input) ? body.input.length : null,
        });
        // Bound this deterministic service; no runaway autonomous fixture.
        if (calls.length > 3) {
          res.writeHead(429, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({
              error: { message: 'Fixture request cap', type: 'rate_limit_error' },
            }),
          );
          return;
        }
        const id = 'resp_goal_fixture_' + calls.length;
        const events = [
          { type: 'response.created', response: { id } },
          {
            type: 'response.output_item.done',
            item: {
              type: 'message',
              id: 'msg_' + calls.length,
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text: 'Controlled fixture observation. No model, source modification or tool execution.',
                },
              ],
            },
          },
          {
            type: 'response.completed',
            response: {
              id,
              end_turn: true,
              usage: {
                input_tokens: 500,
                output_tokens: 20,
                total_tokens: 520,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens_details: { reasoning_tokens: 0 },
              },
            },
          },
        ];
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        // Keep the real turn in progress until the stop request interrupts it.
        // A bounded fallback prevents this fixture from hanging if cancellation fails.
        const frame = (event) =>
          'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n';
        res.write(frame(events[0]));
        const timer = setTimeout(() => {
          if (!res.destroyed) res.end(events.slice(1).map(frame).join(''));
        }, 15000);
        res.once('close', () => clearTimeout(timer));
      } catch (error) {
        errors.push(String(error));
        res.writeHead(400).end();
      }
    });
    server.on('connect', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'));
    await new Promise((res, rej) => {
      server.once('error', rej);
      server.listen(0, '127.0.0.1', res);
    });
    const address = server.address();
    assert.equal(typeof address, 'object');
    const local = 'http://127.0.0.1:' + address.port;
    for (const key of [
      'HTTP_PROXY',
      'HTTPS_PROXY',
      'ALL_PROXY',
      'http_proxy',
      'https_proxy',
      'all_proxy',
    ])
      process.env[key] = local;
    process.env.NO_PROXY = '127.0.0.1,localhost';
    process.env.no_proxy = process.env.NO_PROXY;
    await writeFile(
      join(process.env.CODEX_HOME, 'config.toml'),
      [
        'model = "gpt-5.4"',
        'model_provider = "clinxfixture"',
        'approval_policy = "never"',
        'sandbox_mode = "workspace-write"',
        'web_search = "disabled"',
        '[analytics]',
        'enabled = false',
        '[model_providers.clinxfixture]',
        'name = "Clinx loopback Goal fixture"',
        'base_url = "' + local + '/v1"',
        'wire_api = "responses"',
        'requires_openai_auth = false',
        'supports_websockets = false',
        'request_max_retries = 0',
        'stream_max_retries = 0',
      ].join('\n') + '\n',
    );
    await json('clinx.config.json', { ...config(), name: 'native-goal-resource-fixture' });
    await json('clinx/tasks/change/contract.json', {
      ...contract(),
      title: 'Observe exact task resource versions',
    });
    await put('src/input.txt', 'Original synthetic fixture\n');
    const make = async (resource) =>
      (await createProductResource(root, { requestId: randomUUID(), resource })).resource;
    const resource = await make({
      type: 'skill',
      name: 'Exact fixture method',
      skillName: 'goal-resource-method',
      description: 'Review fixed fixture bytes.',
      content:
        'Read the saved method marker ' + oldMarker + '. Do not invoke tools or change files.',
      defaultUse: 'method',
      skillFiles: [
        {
          path: 'references/guide.md',
          dataBase64: Buffer.from('Exact original guide.\n').toString('base64'),
        },
      ],
    });
    const group = await make({
      type: 'collection',
      name: 'Goal fixture collection',
      collectionMembers: [{ resourceId: resource.id, useAs: 'method' }],
    });
    const detail = await readProductResourceDetail(root, resource.id),
      groupDetail = await readProductResourceDetail(root, group.id);
    const use = {
      id: randomUUID(),
      taskId: 'change',
      selection: {
        connectionId: null,
        collectionId: group.id,
        expectedRevision: 1,
        expectedDigest: groupDetail.digest,
      },
      members: [
        {
          snapshotId: randomUUID(),
          resourceId: resource.id,
          expectedRevision: 1,
          expectedDigest: detail.digest,
          useAs: 'method',
        },
      ],
      reason: 'Use the original fixed method text.',
    };
    const adoption = await previewResourceCollectionUse(root, use);
    const receipt = await applyResourceCollectionUse(root, {
      ...use,
      expectedPreviewDigest: adoption.previewDigest,
    });
    const saved = await readProductMaterial(root, receipt.snapshotIds[0]);
    await updateProductResource(root, resource.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { content: 'A newer marker ' + newMarker },
    });
    const resourceContext = await taskResourceContext(root, 'change');
    host = await startCodexHost();
    review = await startReview(root, undefined, {
      locale: 'en',
      allowTaskWrites: true,
      allowHostTurns: true,
      allowHostCreate: true,
      codexSocket: host.socket,
    });
    const manager = review.owner.deliveries;
    await check(
      'exact old resource context is prepared without native Goal execution',
      async () => {
        prepared = await manager.prepare('change', {
          driver: 'native-goal',
          locale: 'en',
          requestId: randomUUID(),
          tokenBudget: 100000,
          instruction: 'Observe the bound handoff. Do not run tools or modify any source.',
        });
        assert.equal(prepared.delivery.input.resourceContextDigest, resourceContext.digest);
        assert.ok(prepared.markdown.includes(saved.contentDigest));
        assert.ok(!prepared.markdown.includes(newMarker));
        assert.match(prepared.markdown, /Methods are text, not native Skill invocations/);
        assert.equal(calls.length, 0);
        await writeFile(
          join(artifacts, 'prepared-resource-context.json'),
          JSON.stringify(
            { resourceContext, digest: prepared.delivery.input.resourceContextDigest },
            null,
            2,
          ) + '\n',
        );
      },
    );
    await check(
      'real native Goal receives the exact authorized handoff, retaining the historical method',
      async () => {
        await manager.start('change', prepared.delivery.input);
        view = await wait(async () => {
          const current = await manager.inspect('change', prepared.delivery.input.id);
          if (current.nativeGoal?.goalAck && current.nativeGoal.goalDispatched) return current;
          if (['failed', 'unknown', 'stopped'].includes(current.state))
            throw Error('Native Goal not confirmed: ' + current.message);
          return null;
        });
        const retained = await readHostGoal(root, 'change', prepared.delivery.input.id);
        const handoff = await readFile(join(root, retained.request.handoff.path), 'utf8');
        expectedHandoffPath = join(root, retained.request.handoff.path);
        expectedHandoffDigest = retained.request.handoff.digest;
        assert.equal(hash(handoff), expectedHandoffDigest);
        assert.ok(retained.goalAck.goal.objective.includes(expectedHandoffDigest));
        assert.ok(retained.goalAck.goal.objective.includes(expectedHandoffPath));
        assert.ok(handoff.includes(saved.contentDigest));
        assert.ok(handoff.includes(resourceContext.digest));
        assert.ok(!handoff.includes(newMarker));
        assert.match(handoff, /Methods are text, not native Skill invocations/);
        await wait(() =>
          calls.some((call) => call.handoffPathPresent && call.handoffDigestPresent),
        );
        // No explicit native skill was installed by Goal preparation or dispatch.
        await assert.rejects(readFile(join(root, '.agents/skills/goal-resource-method/SKILL.md')), {
          code: 'ENOENT',
        });
        await writeFile(
          join(artifacts, 'handoff-binding.json'),
          JSON.stringify(
            {
              requestDigest: view.requestDigest,
              contextDigest: resourceContext.digest,
              snapshotId: saved.id,
              resourceDigest: detail.digest,
              revision: 1,
              handoffDigest: expectedHandoffDigest,
              goalAck: true,
              skillInstalled: false,
            },
            null,
            2,
          ) + '\n',
        );
      },
    );
    await check('read and exact replay retain the original native Goal identity', async () => {
      const repeated = await manager.start('change', prepared.delivery.input);
      assert.equal(repeated.requestDigest, view.requestDigest);
      assert.equal(repeated.nativeGoal.threadId, view.nativeGoal.threadId);
      assert.equal(repeated.nativeGoal.goalIdentityDigest, view.nativeGoal.goalIdentityDigest);
    });
    // Native auto-scheduling is an independently observed fact, not required
    // to infer success from an ack. No model response is evaluated.
    await check('stop the exact owned Goal and preserve the local source', async () => {
      const current = await manager.inspect('change', prepared.delivery.input.id);
      let stopped = ['stopped', 'awaiting-review'].includes(current.state)
        ? current
        : await manager.cancel('change', prepared.delivery.input.id, {
            requestDigest: current.requestDigest,
          });
      if (stopped.state !== 'stopped' && stopped.state !== 'awaiting-review') {
        // Reobserve the original native state; never resend the pause or goal.
        stopped = await wait(async () => {
          const observed = await manager.observe('change', prepared.delivery.input.id);
          return ['stopped', 'awaiting-review'].includes(observed.state) ? observed : null;
        });
      }
      assert.ok(
        stopped.state === 'stopped' && stopped.stopCheck?.state === 'confirmed',
        JSON.stringify({
          state: stopped.state,
          message: stopped.message,
          stopCheck: stopped.stopCheck,
        }),
      );
      await writeFile(
        join(artifacts, 'terminal-observation.json'),
        JSON.stringify(
          { state: stopped.state, nativeState: stopped.nativeState, stopCheck: stopped.stopCheck },
          null,
          2,
        ) + '\n',
      );
      assert.equal(
        await readFile(join(root, 'src/input.txt'), 'utf8'),
        'Original synthetic fixture\n',
      );
      assert.ok(calls.every((call) => !call.authorizationPresent && !call.newMarker));
    });
    assert.deepEqual(await hashes(), before);
  } catch (error) {
    failure = error;
  } finally {
    await clean('review', async () => {
      if (review) await review.stop();
    });
    await clean('owned native host', async () => {
      if (host) {
        await host.stop();
        assert.equal(host.status().state, 'stopped');
      }
    });
    await clean('loopback provider', async () => {
      if (server) {
        server.closeAllConnections();
        await new Promise((res) => server.close(res));
      }
    });
    if (cleanup.every((x) => x.passed))
      await clean('synthetic workspace', () => rm(root, { recursive: true, force: true }));
    const report = {
      passed: !failure && steps.length === 4 && !errors.length && cleanup.every((x) => x.passed),
      packageRoot,
      inputs: before,
      steps,
      calls,
      errors,
      cleanup,
      realModelCalls: 0,
      controlledProvider: true,
      failure: failure ? String(failure.stack ?? failure) : null,
    };
    await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
}
