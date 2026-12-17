import { open, realpath } from 'node:fs/promises';
import { constants, lstatSync, type BigIntStats } from 'node:fs';
import {
  projectSet,
  projectFile,
  checkParticipation,
  projectRoots,
  type ProjectLink,
} from './linked.js';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { z } from 'zod';
import { bytesHash, digest, ensure } from './identity.js';
import { Candidate, Id } from './schema.js';

export async function readBounded(
  file: string,
  max = 2 * 1024 * 1024,
  expected?: BigIntStats,
): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (expected)
      ensure(
        before.dev === expected.dev &&
          before.ino === expected.ino &&
          before.size === expected.size &&
          before.mtimeNs === expected.mtimeNs &&
          before.ctimeNs === expected.ctimeNs,
        'DRIFT',
        'Selected input changed',
        409,
      );
    ensure(
      before.isFile() && before.size <= BigInt(max),
      'INVALID_FILE',
      'Expected a bounded regular file',
    );
    const buf = Buffer.alloc(Number(before.size) + 1);
    let offset = 0;
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    ensure(
      BigInt(offset) === before.size &&
        before.mtimeNs === after.mtimeNs &&
        before.ctimeNs === after.ctimeNs,
      'DRIFT',
      'Input changed during capture',
      409,
    );
    return buf.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
export async function readJson(file: string, max?: number) {
  const text = new TextDecoder('utf8', { fatal: true }).decode(await readBounded(file, max));
  return JSON.parse(text) as unknown;
}
export const BuildInput = z.strictObject({
  label: z.string(),
  summary: z.string(),
  preview: z.string().optional(),
  configuration: z.string().min(1),
  components: z
    .array(
      z.strictObject({
        id: Id,
        source: z.array(z.string().min(1)).min(1).max(512),
        recipe: z.string().min(1),
        artifact: z.string().min(1),
      }),
    )
    .min(1)
    .max(64),
});
export async function captureBuild(
  root: string,
  raw: unknown,
  links?: ProjectLink[],
): Promise<Candidate> {
  const build = BuildInput.parse(raw);
  const scope = links ? projectSet(root, links) : { root: await realpath(root) };
  checkParticipation(scope, build.components);
  const checkRoots = () => {
    if (!links) return '';
    return digest(
      projectRoots(scope).map((path) => {
        const info = lstatSync(path, { bigint: true });
        ensure(info.isDirectory(), 'DRIFT', 'Build directory changed', 409);
        return [String(info.dev), String(info.ino), String(info.birthtimeNs)];
      }),
    );
  };
  const identity = checkRoots();
  const seen = new Map<string, string>();
  let bytes = 0;
  async function consume(path: string, again = false) {
    const { directory: base, local } = projectFile(scope, path);
    const file = resolve(base, local);
    const rel = relative(base, file);
    ensure(
      rel !== '' &&
        !isAbsolute(path) &&
        !rel.startsWith('..' + sep) &&
        rel !== '..' &&
        (await realpath(file)) === file,
      'OUTSIDE_ROOT',
      'Build inputs must be direct files inside the supplied root',
    );
    const value = await readBounded(file, 128 * 1024 * 1024);
    bytes += value.byteLength;
    ensure(bytes <= 1024 * 1024 * 1024, 'BUDGET', 'Build input budget exceeded');
    const fingerprint = bytesHash(value);
    if (again || seen.has(path))
      ensure(seen.get(path) === fingerprint, 'DRIFT', 'A build input changed', 409);
    seen.set(path, fingerprint);
    return fingerprint;
  }
  const components = [];
  for (const part of build.components) {
    const files = [];
    for (const file of [...new Set(part.source)].sort()) {
      const value = await consume(file);
      // A literal directory named @api in a single checkout is not a linked project.
      // Bind the logical role, so a clean copy on another machine still reproduces it.
      if (scope.links && file.startsWith('@')) {
        const slash = file.indexOf('/');
        files.push([file.slice(1, slash), file.slice(slash + 1), value]);
      } else files.push([file, value]);
    }
    components.push({
      id: part.id,
      source: digest(files),
      artifact: await consume(part.artifact),
      recipe: await consume(part.recipe),
    });
  }
  const configuration = await consume(build.configuration);
  for (const file of seen.keys()) await consume(file, true);
  ensure(identity === checkRoots(), 'DRIFT', 'Build directory changed', 409);
  return Candidate.parse({
    label: build.label,
    summary: build.summary,
    configuration,
    components,
    ...(build.preview ? { preview: build.preview } : {}),
  });
}
