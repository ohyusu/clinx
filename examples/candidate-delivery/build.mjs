import { createHash, randomUUID } from 'node:crypto';
import { mkdir, lstat, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const hash = (value) => createHash('sha256').update(value).digest('hex');
const names = [
  'contract.json',
  'service/query.mjs',
  'service/server.mjs',
  'web/app.mjs',
  'web/index.html',
];
const componentNames = {
  web: ['contract.json', 'web/app.mjs', 'web/index.html'],
  service: ['contract.json', 'service/query.mjs', 'service/server.mjs'],
};

async function readSource(root, name) {
  const path = join(root, 'app', name);
  for (const target of [join(root, 'app'), dirname(path), path]) {
    if ((await lstat(target)).isSymbolicLink()) throw new Error('Source symlinks are unsupported.');
  }
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 65536)
    throw new Error('Source must be a bounded regular file.');
  const bytes = await readFile(path);
  if (bytes.length > 65536) throw new Error('Source grew beyond the size bound.');
  return bytes;
}

export async function verifyBuild(build) {
  const manifest = JSON.parse(await readFile(join(build.directory, 'manifest.json'), 'utf8'));
  if (
    manifest.id !== build.manifest.id ||
    hash(JSON.stringify(manifest)) !== hash(JSON.stringify(build.manifest))
  ) {
    throw new Error('The build manifest changed.');
  }
  for (const [name, digest] of Object.entries(manifest.files)) {
    const path = join(build.directory, name);
    if ((await lstat(path)).isSymbolicLink() || hash(await readFile(path)) !== digest) {
      throw new Error(`Artifact bytes changed: ${name}`);
    }
  }
  return build;
}

// Explicit invocation only. This is a test/example builder, never a discovery hook.
export async function buildCandidate(sourceRoot, outputRoot) {
  const source = resolve(sourceRoot);
  const output = resolve(outputRoot);
  if (output === source || output.startsWith(source + '/')) {
    throw new Error('Build outputs must be outside the source tree.');
  }
  const bytes = {};
  const files = {};
  for (const name of names) {
    bytes[name] = await readSource(source, name);
    files[name] = hash(bytes[name]);
  }
  const contract = JSON.parse(bytes['contract.json'].toString('utf8'));
  if (![1, 2].includes(contract.webProtocol) || ![1, 2].includes(contract.serviceProtocol)) {
    throw new Error('Unsupported example protocol.');
  }
  const builder = await readFile(fileURLToPath(import.meta.url));
  const inputs = { builder: hash(builder), files };
  const components = {};
  for (const [name, included] of Object.entries(componentNames)) {
    const selected = Object.fromEntries(included.map((file) => [file, files[file]]));
    components[name] = {
      artifact: hash(JSON.stringify(selected)),
      protocol: contract[`${name}Protocol`],
      files: selected,
    };
  }
  const identity = {
    version: 1,
    inputDigest: hash(JSON.stringify(inputs)),
    inputs,
    files,
    components,
  };
  const manifest = { ...identity, id: hash(JSON.stringify(identity)) };
  const directory = join(output, manifest.id);
  const temporary = join(output, `.building-${randomUUID()}`);
  await mkdir(output, { recursive: true });
  try {
    await mkdir(temporary);
    for (const name of names) {
      await mkdir(dirname(join(temporary, name)), { recursive: true });
      await writeFile(join(temporary, name), bytes[name], { flag: 'wx' });
    }
    for (const name of names) {
      if (hash(await readSource(source, name)) !== files[name])
        throw new Error('Source changed during build.');
    }
    await writeFile(join(temporary, 'manifest.json'), JSON.stringify(manifest, null, 2), {
      flag: 'wx',
    });
    try {
      await rename(temporary, directory);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
    return await verifyBuild({ directory, manifest });
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
