// Opt-in proof of native Skill body injection through the installed Codex
// process, Clinx's real Workbench and a deterministic loopback Responses
// fixture. This is not an independent model evaluation or a quality benchmark.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync, inflateSync, brotliDecompressSync, zstdDecompressSync } from 'node:zlib';

const [
  ,
  ,
  playwright,
  artifactPath,
  distribution = fileURLToPath(new URL('../', import.meta.url)),
  mode,
] = process.argv;
if (!playwright || !artifactPath)
  throw new Error(
    'Pass Playwright and a dedicated evidence directory, optionally an installed distribution.',
  );
await mkdir(artifactPath, { recursive: true, mode: 0o700 });
const artifacts = await realpath(artifactPath),
  packageRoot = await realpath(distribution);
if (mode !== '--isolated') {
  const home = await mkdtemp(join(artifacts, 'isolated-home-'));
  await mkdir(join(home, '.codex'), { mode: 0o700 });
  const child = spawn(
    process.execPath,
    [fileURLToPath(import.meta.url), resolve(playwright), artifacts, packageRoot, '--isolated'],
    {
      cwd: artifacts,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: home,
        CODEX_HOME: join(home, '.codex'),
        TMPDIR: tmpdir(),
        LANG: 'en_US.UTF-8',
        ...(process.env.CLINX_SKILL_READ_OBSERVATION === '1'
          ? { CLINX_SKILL_READ_OBSERVATION: '1' }
          : {}),
        ...(process.env.CLINX_BROWSER_EXECUTABLE
          ? { CLINX_BROWSER_EXECUTABLE: process.env.CLINX_BROWSER_EXECUTABLE }
          : {}),
      },
    },
  );
  process.exitCode = await new Promise((res, rej) => {
    child.once('error', rej);
    child.once('close', (code) => res(code === 0 ? 0 : 1));
  });
} else {
  assert.ok(process.env.CODEX_HOME?.startsWith(artifacts + '/isolated-home-'));
  const observeReads = process.env.CLINX_SKILL_READ_OBSERVATION === '1';
  const { chromium } = createRequire(import.meta.url)(playwright);
  const fromPackage = (name) => import(pathToFileURL(join(packageRoot, 'dist', name + '.js')).href);
  const { startCodexHost } = await fromPackage('codex-host');
  const { startReview } = await fromPackage('review');
  const { hostSessionScopes } = await fromPackage('host-sessions');
  const { inspectHostTurn } = await fromPackage('review-host-turns');
  const { readNativeSkillReadObservation } = await fromPackage('native-skill-observation');
  const { createProductResource, readProductResourceDetail, updateProductResource } =
    await fromPackage('product-catalog');
  const { projectCatalogSkill } = await fromPackage('product-resource-adapters');
  const { readProductMaterial } = await fromPackage('product-materials');
  const { previewResourceCollectionUse, applyResourceCollectionUse } = await fromPackage(
    'product-resource-collections',
  );
  const root = await realpath(await mkdtemp(join(artifacts, 'workspace-')));
  const oldMarker = 'CLINX_BODY_V1_' + randomUUID(),
    newMarker = 'CLINX_BODY_V2_' + randomUUID();
  const calls = [],
    steps = [],
    cleanup = [],
    errors = [],
    external = [],
    requests = [];
  let host, review, browser, failure, server;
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
    for (let i = 0; i < 240; i++) {
      const x = await fn();
      if (x) return x;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Timed out waiting for exact native terminal');
  };
  const put = async (path, text) => {
    const p = join(root, path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text, { flag: 'wx' });
  };
  const json = (path, obj) => put(path, JSON.stringify(obj, null, 2) + '\n');
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const files = [
    'dist/product-resource-collections.js',
    'dist/task-native-skills.js',
    'dist/native-skill-observation.js',
    'dist/host-skill-discovery.js',
    'dist/review-host-turns.js',
    'dist/review-host-ui.js',
    'dist/review.js',
    'dist/product/execution.js',
  ];
  const hashes = async () =>
    Object.fromEntries(
      await Promise.all(
        files.map(async (path) => [path, hash(await readFile(join(packageRoot, path)))]),
      ),
    );
  const before = await hashes();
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
          encoding = req.headers['content-encoding'];
        const options = { maxOutputLength: 8 * 1024 * 1024 };
        const bytes =
          encoding === 'gzip'
            ? gunzipSync(raw, options)
            : encoding === 'deflate'
              ? inflateSync(raw, options)
              : encoding === 'br'
                ? brotliDecompressSync(raw, options)
                : encoding === 'zstd'
                  ? zstdDecompressSync(raw, options)
                  : raw;
        const body = JSON.parse(bytes.toString('utf8'));
        const text = JSON.stringify(body.input);
        calls.push({
          ordinal: calls.length + 1,
          requestDigest: hash(bytes),
          oldMarker: text.includes(oldMarker),
          newMarker: text.includes(newMarker),
          model: body.model,
          inputItems: Array.isArray(body.input) ? body.input.length : null,
          authorizationPresent: Boolean(req.headers.authorization),
        });
        if (calls.length > 3) throw Error('Unexpected extra fixture request.');
        const id = 'resp_fixture_' + calls.length;
        let toolItem;
        if (observeReads && calls.length === 2) {
          // The loopback fixture, not a model, requests one exact read of the
          // synthetic selected entry. No user path or arbitrary command.
          const tools = (body.tools ?? []).flatMap((tool) =>
            tool.type === 'namespace'
              ? (tool.tools ?? []).map((child) => ({ ...child, namespace: tool.name }))
              : [tool],
          );
          const tool =
            tools.find(
              (tool) => tool.name === 'exec_command' && tool.parameters?.properties?.cmd,
            ) ||
            tools.find(
              (tool) => tool.name === 'shell_command' && tool.parameters?.properties?.command,
            );
          if (!tool)
            throw Error(
              'Expected a supported native read-only command interface; fixture tools: ' +
                JSON.stringify(
                  tools.map((x) => ({ name: x.name, type: x.type, namespace: x.namespace })),
                ).slice(0, 2000),
            );
          const command = 'cat .agents/skills/fixture-boundary/SKILL.md';
          toolItem = {
            type: 'function_call',
            id: 'fc_fixture_read',
            call_id: 'call_fixture_read',
            name: tool.name,
            ...(tool.namespace ? { namespace: tool.namespace } : {}),
            arguments: JSON.stringify({
              [tool.name === 'exec_command' ? 'cmd' : 'command']: command,
              workdir: root,
            }),
          };
          calls.at(-1).fixtureTool = tool.name;
        }
        if (observeReads && calls.length === 3)
          calls.at(-1).fixtureReadOutput = (body.input ?? []).some(
            (item) =>
              item.type === 'function_call_output' && JSON.stringify(item).includes(oldMarker),
          );
        const events = [
          { type: 'response.created', response: { id } },
          {
            type: 'response.output_item.done',
            item: toolItem ?? {
              type: 'message',
              id: 'msg_' + calls.length,
              role: 'assistant',
              content: [
                {
                  type: 'output_text',
                  text:
                    observeReads && calls.length === 3
                      ? 'Controlled fixture response after one actual synthetic read. No real model or additional tool execution.'
                      : 'Controlled fixture response. No model or tool execution.',
                },
              ],
            },
          },
          { type: 'response.completed', response: { id, end_turn: !toolItem } },
        ];
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        res.end(
          events
            .map((event) => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')
            .join(''),
        );
      } catch (error) {
        errors.push('loopback fixture: ' + String(error));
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
    // This process's host inherits only a new isolated home and loopback
    // provider. Set ordinary HTTP proxy variables to reject external traffic.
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
        'sandbox_mode = "read-only"',
        'web_search = "disabled"',
        '[analytics]',
        'enabled = false',
        '[model_providers.clinxfixture]',
        'name = "Clinx controlled loopback fixture"',
        'base_url = "' + local + '/v1"',
        'wire_api = "responses"',
        'requires_openai_auth = false',
        'supports_websockets = false',
        'request_max_retries = 0',
        'stream_max_retries = 0',
      ].join('\n') + '\n',
    );
    await put('src/input.txt', 'Original synthetic fixture\n');
    await json('clinx.config.json', {
      version: 1,
      name: 'native-skill-turn-fixture',
      sources: [{ id: 'main', path: '.', inputs: ['src', 'clinx.config.json'] }],
      checks: [],
    });
    await json('clinx/tasks/change/contract.json', {
      version: 1,
      id: 'change',
      title: '核对资源版本',
      outcome: 'Observe exact fixture input',
      mode: 'implementation',
      scope: ['Synthetic fixture'],
      defaultClaim: 'local',
      claims: ['local'],
      obligations: [
        {
          id: 'behavior',
          description: 'Observe exact fixture input',
          claims: ['local'],
          external: 'Inspect the controlled provider request',
        },
      ],
    });
    const source = (
      await createProductResource(root, {
        requestId: randomUUID(),
        resource: {
          type: 'skill',
          name: '版本绑定核对',
          skillName: 'fixture-boundary',
          description: 'Read the selected fixture method.',
          content:
            'This fixture marker is ' +
            oldMarker +
            '. Do not run tools. Read [guide](references/guide.md) only when authorized.',
          defaultUse: 'method',
          skillFiles: [
            {
              path: 'references/guide.md',
              dataBase64: Buffer.from('# Fixture guide\n').toString('base64'),
            },
          ],
        },
      })
    ).resource;
    const detail = await readProductResourceDetail(root, source.id);
    const selected = {
      connectionId: null,
      resourceId: source.id,
      revision: 1,
      digest: detail.digest,
    };
    const projection = await projectCatalogSkill(root, selected);
    assert.equal(
      (
        await projectCatalogSkill(
          root,
          { ...selected, previewDigest: projection.previewDigest },
          true,
        )
      ).outputVerified,
      true,
    );
    const group = (
      await createProductResource(root, {
        requestId: randomUUID(),
        resource: {
          type: 'collection',
          name: 'Native fixture methods',
          collectionMembers: [{ resourceId: source.id, useAs: 'method' }],
        },
      })
    ).resource;
    const groupDetail = await readProductResourceDetail(root, group.id);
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
          resourceId: source.id,
          expectedRevision: 1,
          expectedDigest: detail.digest,
          useAs: 'method',
        },
      ],
      reason: 'Test exact collection-adopted native version.',
    };
    const adoption = await previewResourceCollectionUse(root, use);
    const receipt = await applyResourceCollectionUse(root, {
      ...use,
      expectedPreviewDigest: adoption.previewDigest,
    });
    assert.equal(receipt.state, 'adopted');
    const saved = await readProductMaterial(root, receipt.snapshotIds[0]);
    await updateProductResource(root, source.id, {
      requestId: randomUUID(),
      expectedRevision: 1,
      changes: { content: 'This fixture marker is ' + newMarker + '. Do not run tools.' },
    });
    host = await startCodexHost();
    review = await startReview(root, undefined, {
      locale: 'zh-CN',
      allowWorkspaceSetup: true,
      allowTaskWrites: true,
      allowHostTurns: true,
      allowHostCreate: true,
      codexSocket: host.socket,
    });
    const bridge = review.owner.hostConnection.turns;
    await check(
      'ordinary native turn is a negative control: no explicit Skill body enters the provider request',
      async () => {
        const scope = await hostSessionScopes(root, 'change');
        const created = await bridge.createSession('change', {
          id: randomUUID(),
          expectedDigest: scope.digest,
        });
        assert.equal(created.state, 'created', created.result?.error);
        const p = await bridge.prepare('change', {
          session: created.result.session,
          instruction: 'Return a short fixture response. Do not read files or invoke tools.',
        });
        assert.equal(Object.hasOwn(p, 'nativeSkills'), false);
        const start = await bridge.start('change', p.input);
        assert.ok(['submitted', 'completed'].includes(start.state), start.result?.error);
        const terminal = await wait(async () => {
          const r = await inspectHostTurn(root, 'change', p.input.id);
          return r.result ? r : null;
        });
        assert.equal(terminal.state, 'completed', terminal.result?.error);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].oldMarker, false);
        assert.equal(calls[0].newMarker, false);
        assert.equal(calls[0].authorizationPresent, false);
        assert.equal(
          (await readNativeSkillReadObservation(root, 'change', p.input.id)).state,
          'disabled',
        );
      },
    );
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CLINX_BROWSER_EXECUTABLE
        ? { executablePath: process.env.CLINX_BROWSER_EXECUTABLE }
        : {}),
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(18000);
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (request.method() === 'POST') requests.push(new URL(request.url()).pathname);
    });
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin === review.origin || ['blob:', 'data:'].includes(u.protocol))
        await route.continue();
      else {
        external.push(u.origin);
        await route.abort();
      }
    });
    await page.goto(review.origin + '/app' + new URL(review.url).hash, {
      waitUntil: 'networkidle',
    });
    await page.goto(review.origin + '/app/work/change?view=work', { waitUntil: 'networkidle' });
    await check(
      'Workbench exposes the explicit native Skill turn entry, without automatically starting work',
      async () => {
        await page.getByText('高级工作方式', { exact: true }).click();
        await page.getByRole('link', { name: '选择技能并核对原生回合', exact: true }).click();
        await page.waitForURL('**/tasks/change/agent*');
        assert.equal(calls.length, 1);
      },
    );
    let operation;
    await check(
      'browser selects the adopted v1, creates a native session and previews exact Skill inputs',
      async () => {
        await page.locator('#manual-work-toggle').waitFor();
        await page.locator('#native-skill-options > summary').click();
        await page.locator('#native-skill-load').click();
        const choice = page.getByRole('checkbox', { name: '版本绑定核对 v1', exact: true });
        await choice.waitFor();
        assert.equal(await choice.isChecked(), false);
        await choice.check();
        const consent = page.locator('#observe-skill-reads');
        assert.equal(await consent.isChecked(), false);
        if (observeReads) await consent.check();
        const instruction = page.locator('#instruction');
        await instruction.evaluate((node) => {
          for (let p = node.parentElement; p; p = p.parentElement)
            if (p.tagName === 'DETAILS') p.open = true;
        });
        await instruction.fill(
          observeReads
            ? '只允许读取本次合成工作区内明确选用的 SKILL.md，不修改任何文件，不调用其他工具。'
            : '请根据明确选择的方法进行只读核对，返回简短结果，不调用工具。',
        );
        await page.locator('#session-create').click();
        await page
          .locator('#preview-native-skill-list')
          .getByText(/fixture-boundary · v1/)
          .waitFor();
        await page.screenshot({
          path: join(artifacts, 'native-skill-turn-preview.png'),
          fullPage: true,
        });
        assert.equal(calls.length, 1);
      },
    );
    await check(
      'actual Codex injects only the reviewed v1 Skill body into the loopback provider request',
      async () => {
        const sent = page.waitForResponse(
          (r) =>
            new URL(r.url()).pathname === '/tasks/change/api/host-turns' &&
            r.request().method() === 'POST',
        );
        await page.locator('#send').click();
        const response = await sent;
        assert.equal(response.status(), 202);
        const record = await response.json();
        operation = record.request.input.id;
        const terminal = await wait(async () => {
          const r = await inspectHostTurn(root, 'change', operation);
          return r.result ? r : null;
        });
        assert.equal(terminal.state, 'completed', terminal.result?.error);
        assert.equal(terminal.request.nativeSkills[0].revision, 1);
        assert.equal(terminal.request.nativeSkills[0].snapshotId, saved.id);
        assert.equal(terminal.request.nativeSkills[0].resourceDigest, detail.digest);
        assert.equal(calls.length, observeReads ? 3 : 2);
        assert.equal(calls[1].oldMarker, true);
        assert.equal(calls[1].newMarker, false);
        assert.equal(calls[1].authorizationPresent, false);
        if (observeReads) {
          assert.equal(calls[2].fixtureReadOutput, true);
          assert.equal(calls[2].authorizationPresent, false);
        }
        await page.screenshot({
          path: join(artifacts, 'native-skill-turn-result.png'),
          fullPage: true,
        });
      },
    );
    if (observeReads)
      await check(
        'actual native read classification is retained without raw command/output and is independently removable in Workbench',
        async () => {
          const terminal = await inspectHostTurn(root, 'change', operation);
          const observed = await wait(async () => {
            const value = await readNativeSkillReadObservation(root, 'change', operation);
            return value.state === 'available' ? value : null;
          });
          assert.equal(observed.observation.skills[0].completedReadItems, 1);
          assert.equal(observed.observation.skills[0].revision, 1);
          assert.equal(observed.observation.skills[0].snapshotId, saved.id);
          for (const forbidden of [root, oldMarker, newMarker, 'cat .agents', 'call_fixture_read'])
            assert.equal(JSON.stringify(observed).includes(forbidden), false);
          await page.locator('#native-read-load').click();
          await page
            .locator('#native-read-items')
            .getByText(/fixture-boundary · v1 · 1/)
            .waitFor();
          await page.screenshot({
            path: join(artifacts, 'native-read-observation.png'),
            fullPage: true,
          });
          await writeFile(
            join(artifacts, 'redacted-observation.json'),
            JSON.stringify(observed, null, 2) + '\n',
          );
          await page.locator('#native-read-confirm').check();
          await page.locator('#native-read-remove').click();
          await page
            .locator('#native-read-status')
            .getByText(/无保留的可选观测/)
            .waitFor();
          assert.equal(
            (await readNativeSkillReadObservation(root, 'change', operation)).state,
            'not-retained',
          );
          assert.deepEqual(
            (await inspectHostTurn(root, 'change', operation)).result,
            terminal.result,
          );
        },
      );
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    assert.deepEqual(await hashes(), before);
  } catch (error) {
    failure = error;
  } finally {
    await clean('browser', async () => {
      if (browser) await browser.close();
    });
    await clean('review', async () => {
      if (review) await review.stop();
    });
    await clean('native host', async () => {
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
      passed: !failure && steps.length === (observeReads ? 5 : 4) && cleanup.every((x) => x.passed),
      packageRoot,
      packageInputs: before,
      steps,
      calls,
      requests,
      errors,
      external,
      cleanup,
      realModelCalls: 0,
      controlledProvider: true,
      controlledReadFixture: observeReads,
      failure: failure ? String(failure.stack ?? failure) : null,
    };
    await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
    if (!report.passed) process.exitCode = 1;
  }
}
