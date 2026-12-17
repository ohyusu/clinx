import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
  type KeyObject,
} from 'node:crypto';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bytesHash, canonical, digest, ensure } from '../identity.js';
import { readBounded } from '../evidence.js';
import { Id } from '../schema.js';
import { Policy } from './model.js';

export async function input(path: string) {
  const bytes = await readBounded(path, 2 * 1024 * 1024);
  try {
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)) as unknown;
  } catch {
    throw new Error('Expected a UTF-8 JSON document');
  }
}

function publicLabel(key: KeyObject) {
  return key.export({ format: 'der', type: 'spki' }).toString('base64');
}

function publicObject(label: string) {
  const key = createPublicKey({ key: Buffer.from(label, 'base64'), format: 'der', type: 'spki' });
  ensure(
    key.asymmetricKeyType === 'ed25519' && publicLabel(key) === label,
    'KEY',
    'Expected a canonical Ed25519 public key',
  );
  return key;
}

export async function generate(id: string, file: string) {
  Id.parse(id);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  await writeFile(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
    flag: 'wx',
    mode: 0o600,
  });
  return { id, publicKey: publicLabel(publicKey) };
}

export async function signature(keyFile: string, expected: string, value: unknown) {
  const info = await lstat(keyFile);
  ensure(
    info.isFile() &&
      info.nlink === 1 &&
      (!process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0)),
    'KEY',
    'Use a private regular signing key with owner-only access',
  );
  const privateKey = createPrivateKey(await readBounded(keyFile, 16384));
  ensure(
    privateKey.asymmetricKeyType === 'ed25519' &&
      publicLabel(createPublicKey(privateKey)) === expected,
    'KEY',
    'The signing key does not match the selected role',
  );
  return sign(null, Buffer.from(canonical(value)), privateKey).toString('base64');
}
export function authentic(publicKey: string, value: unknown, stamp: string) {
  const raw = Buffer.from(stamp, 'base64');
  return (
    raw.toString('base64') === stamp &&
    verify(null, Buffer.from(canonical(value)), publicObject(publicKey), raw)
  );
}
export async function trust(path: string) {
  const policy = Policy.parse(await input(path));
  for (const p of [policy.coordinator, ...policy.authors, ...policy.inspectors])
    publicObject(p.publicKey);
  return { policy, digest: digest(policy) };
}

async function readArtifact(path: string, limit: number) {
  const before = await lstat(path);
  ensure(
    before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= limit,
    'ARTIFACT',
    'Expected a nonempty single-link regular file within the size limit',
  );
  const bytes = await readBounded(path, limit);
  const after = await lstat(path);
  ensure(
    before.dev === after.dev &&
      before.ino === after.ino &&
      before.size === bytes.length &&
      after.nlink === 1 &&
      before.mtimeMs === after.mtimeMs &&
      before.ctimeMs === after.ctimeMs,
    'DRIFT',
    'Artifact changed during review',
  );
  return { digest: bytesHash(bytes), bytes: bytes.length };
}
export async function packageId(path: string) {
  return (await readArtifact(path, 128 * 1024 * 1024)).digest;
}
export async function evidenceReader(root: string) {
  ensure((await lstat(root)).isDirectory(), 'EVIDENCE', 'Select a local evidence directory');
  const base = await realpath(root);
  let used = 0,
    attempts = 0;
  return async (path: string) => {
    // The form and report schemas allow only simple relative file names.
    const file = join(base, path);
    ensure(
      ++attempts <= 1024 && (await realpath(file)) === file,
      'EVIDENCE',
      'Evidence must stay inside the selected directory',
    );
    const data = await readArtifact(file, Math.min(16 * 1024 * 1024, 256 * 1024 * 1024 - used));
    used += data.bytes;
    return { path, ...data };
  };
}
