import { fork } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { verifyBuild } from '../build.mjs';
import { capture, body } from '../observe.mjs';

async function startService(build) {
  await verifyBuild(build);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = fork(join(build.directory, 'service/server.mjs'), [], {
    env,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4096);
  });
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.connected) child.send('stop');
    const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const receipt = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Service startup timed out.')), 10000);
      const finish = (error, value) => {
        clearTimeout(timeout);
        child.off('message', onMessage);
        child.off('exit', onExit);
        child.off('error', onError);
        if (error) reject(error);
        else resolve(value);
      };
      const onMessage = (message) => {
        if (message?.type === 'listening') finish(null, message);
      };
      const onExit = () => finish(new Error(`Service exited before startup: ${stderr}`));
      const onError = (error) => finish(error);
      child.once('message', onMessage);
      child.once('exit', onExit);
      child.once('error', onError);
    });
    if (
      receipt.artifact !== build.manifest.components.service.artifact ||
      JSON.stringify(receipt.loadedFiles) !==
        JSON.stringify(build.manifest.components.service.files)
    ) {
      throw new Error('Service launch did not load the intended artifact.');
    }
    return { receipt, url: `http://127.0.0.1:${receipt.port}`, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

// The caller owns this local test environment. Selection is an in-process test
// capability, never an HTTP deployment endpoint or a clinx runtime feature.
export async function startHarness(
  initial,
  { launchService = startService, forwardQueries = false } = {},
) {
  const services = [];
  let selected;
  const select = async ({ webBuild, serviceBuild, declaredWeb, restartService = false }) => {
    await verifyBuild(webBuild);
    await verifyBuild(serviceBuild);
    let service =
      !restartService && services.find((entry) => entry.buildId === serviceBuild.manifest.id);
    if (!service) {
      service = { ...(await launchService(serviceBuild)), buildId: serviceBuild.manifest.id };
      services.push(service);
      if (
        service.receipt.artifact !== serviceBuild.manifest.components.service.artifact ||
        JSON.stringify(service.receipt.loadedFiles) !==
          JSON.stringify(serviceBuild.manifest.components.service.files)
      ) {
        await service.stop();
        services.pop();
        throw new Error('Service launch did not load the intended artifact.');
      }
    }
    const files = {};
    for (const [route, file] of Object.entries({
      '/': 'web/index.html',
      '/app.mjs': 'web/app.mjs',
      '/contract.json': 'contract.json',
    })) {
      files[route] = await readFile(join(webBuild.directory, file));
    }
    selected = {
      entryInstance: randomUUID(),
      webArtifact: declaredWeb ?? webBuild.manifest.components.web.artifact,
      files,
      service,
    };
    return { entryInstance: selected.entryInstance, service: service.receipt };
  };
  const server = createServer(async (request, response) => {
    const current = selected;
    if (request.method !== 'GET' || !current) {
      response.writeHead(404).end();
      return;
    }
    const headers = { 'cache-control': 'no-store', 'x-entry-instance': current.entryInstance };
    if (request.url === '/_runtime') {
      response.writeHead(200, { ...headers, 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          entryInstance: current.entryInstance,
          webArtifact: current.webArtifact,
          service: current.service.receipt,
        }),
      );
    } else if (Object.hasOwn(current.files, request.url)) {
      response.writeHead(200, {
        ...headers,
        'content-type':
          request.url === '/'
            ? 'text/html'
            : request.url.endsWith('.mjs')
              ? 'text/javascript'
              : 'application/json',
      });
      response.end(current.files[request.url]);
    } else if (
      request.url === '/api/items' ||
      (forwardQueries && request.url?.startsWith('/api/items?'))
    ) {
      try {
        // Only this route is forwarded. An explicit native consumer fixture may
        // also exercise its query contract, never another origin or path.
        const captured = await capture(new URL(request.url, current.service.url));
        response.writeHead(captured.status, {
          ...headers,
          'content-type': 'application/json',
          'x-candidate-artifact': captured.headers['x-candidate-artifact'],
          'x-candidate-instance': captured.headers['x-candidate-instance'],
        });
        response.end(body(captured));
      } catch {
        response.writeHead(502, headers).end('Service unavailable');
      }
    } else response.writeHead(404, headers).end();
  });
  try {
    await select(initial);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return {
      url: `http://127.0.0.1:${server.address().port}`,
      select,
      close: async () => {
        server.closeAllConnections();
        if (server.listening) await new Promise((resolve) => server.close(resolve));
        await Promise.all(services.map((service) => service.stop()));
      },
    };
  } catch (error) {
    server.closeAllConnections();
    server.close();
    await Promise.all(services.map((service) => service.stop()));
    throw error;
  }
}
