import { spawnSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const compiler = new URL('../node_modules/typescript/bin/tsc', import.meta.url);
const result = spawnSync(
  process.execPath,
  [fileURLToPath(compiler), '-p', 'web/product/tsconfig.json'],
  { cwd: fileURLToPath(root), stdio: 'inherit' },
);
if (result.status !== 0) process.exit(result.status ?? 1);
await mkdir(new URL('dist/product/', root), { recursive: true });
await copyFile(new URL('web/product/style.css', root), new URL('dist/product/style.css', root));
