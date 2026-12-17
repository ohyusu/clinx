import { body } from '../observe.mjs';
import { hash } from '../build.mjs';

// This oracle is fixed while the product source changes. It exercises the real
// fetched page module in Node, not a browser or a fabricated DOM. Only invoke it
// on the caller-owned example and an independently held expected build.
export async function consumerOracle(observation, expectedBuild) {
  const issues = [];
  const records = observation.records;
  if (records.length !== 6 || records.some((record) => record.status !== 200)) {
    return { outcome: 'inconclusive', issues: ['Consumer responses are incomplete.'] };
  }
  if (
    observation.candidate !== expectedBuild.manifest.id ||
    observation.relationship !== 'matched'
  ) {
    issues.push('The entry is not consistently serving the intended artifacts.');
  }
  if (records.some((record) => hash(body(record)) !== record.sha256)) {
    return { outcome: 'fail', issues: ['Captured response bytes no longer match their digests.'] };
  }
  try {
    const entry = new URL(observation.entry);
    const routes = ['/_runtime', '/', '/app.mjs', '/contract.json', '/api/items', '/_runtime'];
    if (
      entry.protocol !== 'http:' ||
      entry.hostname !== '127.0.0.1' ||
      entry.username ||
      entry.password ||
      entry.pathname !== '/' ||
      entry.search ||
      entry.hash ||
      records.some((record, index) => record.url !== new URL(routes[index], entry).href)
    )
      return {
        outcome: 'fail',
        issues: ['Captured responses do not belong to the exact root entry.'],
      };
    const first = JSON.parse(body(records[0]).toString('utf8'));
    const last = JSON.parse(body(records[5]).toString('utf8'));
    const validInstance = (value) =>
      typeof value === 'string' &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
    const files = {
      'contract.json': hash(body(records[3])),
      'web/app.mjs': hash(body(records[2])),
      'web/index.html': hash(body(records[1])),
    };
    const actualWeb = hash(JSON.stringify(files));
    if (
      actualWeb !== expectedBuild.manifest.components.web.artifact ||
      first.webArtifact !== actualWeb ||
      last.webArtifact !== actualWeb
    ) {
      issues.push('The actual web bytes disagree with the expected artifact or runtime metadata.');
    }
    if (
      !validInstance(first.entryInstance) ||
      first.entryInstance !== last.entryInstance ||
      records.some((record) => record.headers['x-entry-instance'] !== first.entryInstance)
    ) {
      issues.push('The entry changed during consumer verification.');
    }
    const service = expectedBuild.manifest.components.service;
    if (
      !validInstance(first.service?.instance) ||
      first.service?.artifact !== service.artifact ||
      last.service?.instance !== first.service?.instance ||
      last.service?.artifact !== service.artifact ||
      JSON.stringify(last.service?.loadedFiles) !== JSON.stringify(service.files) ||
      JSON.stringify(first.service?.loadedFiles) !== JSON.stringify(service.files) ||
      records[4].headers['x-candidate-artifact'] !== service.artifact ||
      records[4].headers['x-candidate-instance'] !== first.service?.instance
    ) {
      issues.push(
        'The service response does not match the intended runtime instance and artifact.',
      );
    }
  } catch {
    return { outcome: 'fail', issues: ['Runtime response structure is invalid.'] };
  }
  const moduleBytes = body(records[2]);
  // Never execute arbitrary fetched source. The original expected bytes must
  // match before the isolated test evaluates this example's decoder.
  if (hash(moduleBytes) !== expectedBuild.manifest.files['web/app.mjs']) {
    return { outcome: 'fail', issues: [...issues, 'The fetched page module is another version.'] };
  }
  try {
    const page = await import(`data:text/javascript;base64,${moduleBytes.toString('base64')}`);
    const payload = JSON.parse(body(records[4]).toString('utf8'));
    const rendered = page.decode(payload);
    if (!Array.isArray(rendered.items) || rendered.items.some((item) => item.archived !== false)) {
      issues.push('Archived items remain visible.');
    }
    if (
      JSON.stringify(rendered.items.map((item) => item.id)) !== JSON.stringify(['draft', 'review'])
    ) {
      issues.push('The pending item list does not match the business expectation.');
    }
    if (rendered.total !== 2 || rendered.total !== rendered.items.length) {
      issues.push('The pending item count is wrong.');
    }
  } catch (error) {
    issues.push(`The actual page decoder failed: ${error.message}`);
  }
  return { outcome: issues.length ? 'fail' : 'pass', issues };
}
