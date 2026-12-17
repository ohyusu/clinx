import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pending } from './query.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const root = new URL('../', import.meta.url);
const files = {};
for (const name of ['contract.json', 'service/query.mjs', 'service/server.mjs']) {
  files[name] = hash(await readFile(new URL(name, root)));
}
const artifact = hash(JSON.stringify(files));
const instance = randomUUID();
const contract = JSON.parse(await readFile(new URL('contract.json', root), 'utf8'));
const manifest = JSON.parse(await readFile(new URL('manifest.json', root), 'utf8'));
if (manifest.components.service.artifact !== artifact) {
  throw new Error('The service files no longer match the built artifact.');
}
const items = [
  { id: 'draft', title: 'Prepare the draft', archived: false },
  { id: 'archive', title: 'An archived item', archived: true },
  { id: 'review', title: 'Review the change', archived: false },
];
const server = createServer((request, response) => {
  if (request.method !== 'GET' || request.url !== '/api/items') {
    response.writeHead(404).end();
    return;
  }
  const selected = pending(items);
  const body =
    contract.serviceProtocol === 1
      ? { protocol: 1, items: selected }
      : { protocol: 2, records: selected, total: selected.length };
  response.writeHead(200, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'x-candidate-artifact': artifact,
    'x-candidate-instance': instance,
  });
  response.end(JSON.stringify(body));
});
server.listen(0, '127.0.0.1', () => {
  process.send?.({
    type: 'listening',
    port: server.address().port,
    instance,
    artifact,
    loadedFiles: files,
    executable: fileURLToPath(import.meta.url),
  });
});
const stop = () => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
};
process.on('message', (message) => {
  if (message === 'stop') stop();
});
process.on('disconnect', stop);
