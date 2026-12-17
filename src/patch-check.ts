import { comparePatchText, patchPaths } from './patch-text.js';
export { patchPaths };

type Base = { path: string; sha256: string };
type Input = { diff: string; bases?: readonly Base[] | undefined };
type Item = {
  path: string;
  state: 'match' | 'unbound' | 'different' | 'mismatch' | 'missing' | 'unsupported';
  line?: number;
  hunks: number;
};
export type PatchCheck = {
  state: 'match' | 'unbound' | 'different' | 'incomplete' | 'unsupported';
  items: Item[];
  bases?: Base[];
};

export function validPatchBases(input: Input) {
  if (input.bases === undefined) return true;
  const paths = patchPaths(input.diff);
  const bases = input.bases;
  return (
    Array.isArray(bases) &&
    !!paths &&
    paths.length === bases.length &&
    paths.every((path, i) => {
      const entry = bases[i];
      return (
        entry?.path === path &&
        typeof entry.sha256 === 'string' &&
        /^[0-9a-f]{64}$/u.test(entry.sha256)
      );
    })
  );
}

// Take ownership of all bytes and metadata before the first await. Callers
// decide whether to disclose the author's fingerprints. Never return a
// fingerprint from a divergent or partial comparison.
export async function checkPatch(
  input: Input,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<PatchCheck> {
  const invalid: PatchCheck = { state: 'unsupported', items: [] };
  const paths = patchPaths(input.diff);
  if (!paths || !validPatchBases(input) || files.size > paths.length) return invalid;
  const expected = input.bases?.map((entry) => entry.sha256);
  let remaining = 8 * 1024 * 1024;
  const copies = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [path, bytes] of files) {
    if (
      !paths.includes(path) ||
      !(bytes instanceof Uint8Array) ||
      !(bytes.buffer instanceof ArrayBuffer) ||
      bytes.byteLength > 2 * 1024 * 1024 ||
      (remaining -= bytes.byteLength) < 0
    )
      return invalid;
    copies.set(path, Uint8Array.from(bytes));
  }
  const results = comparePatchText(input.diff, copies);
  if (!results) return invalid;
  const bases: Base[] = [];
  const items: Item[] = [];
  for (const [i, item] of results.entries()) {
    if (item.state !== 'match') {
      items.push(item);
      continue;
    }
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', copies.get(item.path)!);
      const sha256 = Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      bases.push({ path: item.path, sha256 });
      items.push({
        ...item,
        state: !expected ? 'unbound' : expected[i] === sha256 ? 'match' : 'different',
      });
    } catch {
      items.push({ ...item, state: 'unsupported' });
    }
  }
  if (items.some((i) => i.state === 'unsupported')) return { state: 'unsupported', items };
  if (items.some((i) => i.state === 'missing')) return { state: 'incomplete', items };
  if (items.some((i) => i.state === 'different' || i.state === 'mismatch'))
    return { state: 'different', items };
  return { state: expected ? 'match' : 'unbound', items, bases };
}
