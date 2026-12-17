import { boundedPath, canonical, readBounded, sha256 } from './files.js';
import { evidenceStore, validateEvidenceRecord } from './evidence-store.js';
import { listEvidence } from './evidence.js';
import { evidenceSchema } from './schema.js';

export async function inspectObservation(root: string, taskId: string, recordId: string) {
  evidenceSchema.shape.id.parse(recordId);
  const result = await listEvidence(root, taskId, recordId);
  // Feedback pins raw record bytes, while artifact inspection uses the normalized
  // record digest. Keep these identities distinct and reject a changed read.
  let recordSha256: string | null = null;
  const inspected = result.records[0]?.record;
  if (inspected) {
    const bytes = await readBounded(
      await boundedPath(root, `${evidenceStore(taskId)}/${recordId}/record.json`),
    );
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error('Observation changed during inspection; inspect it again');
    }
    const record = validateEvidenceRecord(evidenceSchema.parse(value), taskId, recordId);
    if (canonical(record) !== canonical(inspected))
      throw new Error('Observation changed during inspection; inspect it again');
    recordSha256 = sha256(bytes);
  }
  return {
    ...result,
    records: result.records.map((entry) => ({
      ...entry,
      recordDigest: entry.record ? sha256(canonical(entry.record)) : null,
      recordSha256: entry.record ? recordSha256 : null,
    })),
  };
}

// Only archived, declared bytes are downloadable. Never fall back to an original
// project path when an archive is missing or damaged.
export async function observationArtifact(
  root: string,
  taskId: string,
  recordId: string,
  index: number,
  expectedRecordDigest: string,
) {
  evidenceSchema.shape.id.parse(recordId);
  if (!Number.isInteger(index) || index < 0 || index > 7)
    throw new Error('Artifact index must be 0..7');
  if (!/^[a-f0-9]{64}$/.test(expectedRecordDigest))
    throw new Error('Inspect the observation before downloading an artifact');
  const directory = await boundedPath(root, `${evidenceStore(taskId)}/${recordId}`);
  const readRecord = async () => {
    const bytes = await readBounded(await boundedPath(directory, 'record.json'));
    let value: unknown;
    try {
      value = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new Error('Invalid evidence JSON; inspect the saved record locally');
    }
    const record = validateEvidenceRecord(evidenceSchema.parse(value), taskId, recordId);
    if (sha256(canonical(record)) !== expectedRecordDigest)
      throw new Error('Observation changed since inspection; inspect it again');
    return record;
  };
  const record = await readRecord();
  const artifact = record.artifacts[index];
  if (!artifact) throw new Error('Artifact is not declared in this observation');
  const bytes = await readBounded(await boundedPath(directory, artifact.path), artifact.bytes);
  if (bytes.length !== artifact.bytes || sha256(bytes) !== artifact.sha256)
    throw new Error('Artifact integrity mismatch; download refused');
  await readRecord();
  return { bytes, artifact, filename: `${recordId}-${index}.bin` };
}
