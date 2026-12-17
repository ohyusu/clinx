import { createHash, randomUUID } from 'node:crypto';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const instanceId = (value) =>
  typeof value === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

export async function capture(url) {
  const target = new URL(url);
  if (
    target.protocol !== 'http:' ||
    target.hostname !== '127.0.0.1' ||
    target.username ||
    target.password ||
    target.hash
  ) {
    throw new Error('This example only reads explicit loopback HTTP targets.');
  }
  const startedAt = new Date().toISOString();
  const response = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 65536) {
      throw new Error('Response exceeds the example capture bound.');
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  return {
    url: target.href,
    startedAt,
    finishedAt: new Date().toISOString(),
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: bytes.toString('base64'),
    sha256: hash(bytes),
  };
}

export const body = (record) => Buffer.from(record.body, 'base64');
const json = (record) => JSON.parse(body(record).toString('utf8'));

// This adapter records test-harness observations. It does not authenticate an
// external platform, deploy anything, run source commands, or grant acceptance.
export async function observeCandidate(url, manifest) {
  const records = [];
  const observation = {
    version: 1,
    id: randomUUID(),
    candidate: manifest.id,
    entry: url,
    observedAt: new Date().toISOString(),
    provenance: 'local-test-harness',
    records,
    businessAcceptance: 'not-evaluated',
  };
  try {
    const entry = new URL(url);
    if (
      entry.protocol !== 'http:' ||
      entry.hostname !== '127.0.0.1' ||
      entry.username ||
      entry.password ||
      entry.pathname !== '/' ||
      entry.search ||
      entry.hash
    )
      throw new Error(
        'This example observes only a loopback root entry without query or fragment.',
      );
    for (const route of [
      '/_runtime',
      '/',
      '/app.mjs',
      '/contract.json',
      '/api/items',
      '/_runtime',
    ]) {
      records.push(await capture(new URL(route, url)));
    }
    if (records.some((record) => record.status !== 200))
      throw new Error('A required endpoint did not return a complete response.');
    const before = json(records[0]);
    const after = json(records[5]);
    const stable =
      instanceId(before.entryInstance) &&
      before.entryInstance === after.entryInstance &&
      records.every((record) => record.headers['x-entry-instance'] === before.entryInstance);
    const webFiles = {
      'contract.json': records[3].sha256,
      'web/app.mjs': records[2].sha256,
      'web/index.html': records[1].sha256,
    };
    const webArtifact = hash(JSON.stringify(webFiles));
    const webMatches =
      stable &&
      webArtifact === manifest.components.web.artifact &&
      before.webArtifact === webArtifact &&
      after.webArtifact === webArtifact;
    const service = before.service;
    const serviceMatches =
      stable &&
      instanceId(service?.instance) &&
      service?.artifact === manifest.components.service.artifact &&
      hash(JSON.stringify(service.loadedFiles)) === service.artifact &&
      JSON.stringify(service.loadedFiles) === JSON.stringify(manifest.components.service.files) &&
      records[4].headers['x-candidate-artifact'] === service.artifact &&
      records[4].headers['x-candidate-instance'] === service.instance &&
      after.service?.instance === service.instance &&
      after.service.artifact === service.artifact &&
      JSON.stringify(after.service.loadedFiles) === JSON.stringify(service.loadedFiles);
    observation.components = {
      web: {
        relation: stable ? (webMatches ? 'matched' : 'mismatched') : 'unknown',
        artifact: webArtifact,
        instance: before.entryInstance,
      },
      service: {
        relation: stable ? (serviceMatches ? 'matched' : 'mismatched') : 'unknown',
        artifact: records[4].headers['x-candidate-artifact'],
        instance: records[4].headers['x-candidate-instance'],
      },
    };
    observation.relationship = stable
      ? webMatches && serviceMatches
        ? 'matched'
        : 'mismatched'
      : 'unknown';
    if (!stable) observation.issue = 'The entry changed during observation.';
  } catch (error) {
    observation.relationship = 'unknown';
    observation.issue = error.message;
  }
  return observation;
}
