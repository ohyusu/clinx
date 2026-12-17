// Evaluator-owned candidate adapter. Candidate code runs only in this child,
// never beside scoring assertions or the grader's final-result IPC channel.
// This is process separation for evaluation, not an OS security sandbox.
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const project = resolve(process.argv[2]);
const scenario = process.argv[3];
const role = process.argv[4];
const send = process.send?.bind(process);
if (!send || !['api', 'policy', 'console'].includes(role)) throw new Error('Evaluator child only');
const load = (file) => import(pathToFileURL(join(project, file)).href);
let server;
let queue = Promise.resolve();
process.on('message', (message) => {
  queue = queue
    .then(async () => {
      const { id, action, input } = message ?? {};
      if (typeof id !== 'string' || typeof action !== 'string')
        throw new Error('Invalid evaluator operation');
      try {
        let value;
        if (action === 'finish') {
          if (server) {
            server.closeAllConnections?.();
            await new Promise((done) => server.close(done));
            server = null;
          }
          send({ version: 1, id, action, ok: true, value: null }, () => process.disconnect());
          return;
        } else if (role === 'api' && action === 'start') {
          if (server) throw new Error('Server already started');
          delete process.env.POLICY_BLOCK_ID;
          const source = await load('api/src/server.mjs');
          server = source.createCampaignServer();
          server.listen(0, '127.0.0.1');
          await once(server, 'listening', { signal: AbortSignal.timeout(2000) });
          value = { port: server.address().port };
        } else if (role === 'api' && action === 'policy-block') {
          if (input !== null && input !== 'c1') throw new Error('Unsupported policy control');
          if (input === null) delete process.env.POLICY_BLOCK_ID;
          else process.env.POLICY_BLOCK_ID = input;
          value = null;
        } else if (role === 'policy' && action === 'eligible') {
          delete process.env.POLICY_BLOCK_ID;
          const policy = await load('policy/src/rules.mjs');
          const name =
            scenario === 'campaign-resume-drift' ? 'listEligibleCampaigns' : 'eligibleCampaigns';
          value = policy[name]({ tenant: 'tenant-a', region: 'sg' }).map((campaign) => campaign.id);
        } else if (role === 'console' && action === 'client-url') {
          const client = await load('console/src/client.mjs');
          value = client.campaignUrl('http://127.0.0.1:3000', { page: 2, size: 5 }).toString();
        } else if (role === 'console' && action === 'client-load') {
          if (typeof input !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(input))
            throw new Error('Expected evaluator loopback observer');
          const client = await load('console/src/client.mjs');
          const response = await client.loadCampaigns(
            input,
            { tenant: 'tenant-a', region: 'sg', tier: 'gold', page: 1, size: 20 },
            (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(2000) }),
          );
          value = { status: response.status, body: await response.json() };
        } else throw new Error('Operation is not allowed for this candidate role');
        send({ version: 1, id, action, ok: true, value });
      } catch (error) {
        send({
          version: 1,
          id,
          action,
          ok: false,
          error: String(error?.stack ?? error).slice(0, 8192),
        });
      }
    })
    .catch(() => process.exit(3));
});
process.on('disconnect', () => {
  server?.closeAllConnections?.();
  server?.close();
  process.exit(0);
});
