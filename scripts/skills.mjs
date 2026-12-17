import { lstatSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../skills/', import.meta.url));
const mode = process.argv[2] ?? 'check';
if (!['sync', 'check'].includes(mode) || process.argv.length > 3)
  throw Error('Expected sync or check');
const regular = (path) => {
  if (!lstatSync(path).isFile()) throw Error('Expected a plain file: ' + path);
  return readFileSync(path, 'utf8');
};
for (const name of ['clinx-knowledge', 'clinx-delivery']) {
  const folder = join(root, name);
  if (!lstatSync(folder).isDirectory() || !lstatSync(join(folder, 'references')).isDirectory())
    throw Error('Expected Skill directories');
  const entry = regular(join(folder, 'SKILL.md'));
  if (!entry.startsWith('---\nname: ' + name + '\ndescription: ') || !entry.includes('\n---\n'))
    throw Error('Incorrect metadata for ' + name);
  if (!JSON.parse(regular(join(folder, 'clinx.json'))).version) throw Error('Missing version');
  if (name === 'clinx-delivery') {
    const original = join(root, 'clinx-knowledge/references');
    for (const file of readdirSync(original)) {
      if (!/^[a-z-]+\.md$/.test(file)) throw Error('Unexpected shared reference');
      const content = regular(join(original, file));
      const target = join(folder, 'references', file);
      const exists = lstatSync(target, { throwIfNoEntry: false });
      if (exists && regular(target) === content) continue;
      if (mode !== 'sync') throw Error('Divergent ' + file + '. Run npm run skills:sync');
      if (exists && exists.nlink !== 1) throw Error('Shared file has multiple owners');
      writeFileSync(target, content, { flag: exists ? 'w' : 'wx' });
    }
  }
  const links = [...entry.matchAll(/\]\(references\/([\w-]+\.md)\)/g)].map((m) => m[1]);
  const files = readdirSync(join(folder, 'references'));
  if (
    !links.length ||
    files.some((f) => !links.includes(f)) ||
    links.some((f) => !files.includes(f))
  )
    throw Error('Check references for ' + name);
  for (const file of files) regular(join(folder, 'references', file));
}
