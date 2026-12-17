import { execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { z } from 'zod';
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '--pretty', 'false'], {
  stdio: 'inherit',
});
const {
  publicSchemas,
  qualificationSchemas,
  evaluationSchemas,
  executionSchemas,
  Share,
  BuildInput,
  Probe,
  DevicePlan,
  DeviceTrace,
  DeliveryPlan,
  DeliveryProfile,
} = await import('../dist/index.js');
const schemas = {
  ...publicSchemas,
  ...qualificationSchemas,
  ...evaluationSchemas,
  ...executionSchemas,
  Share,
  BuildInput,
  Probe,
  DevicePlan,
  DeviceTrace,
  DeliveryPlan,
  DeliveryProfile,
};
mkdirSync('schemas', { recursive: true });
for (const [name, schema] of Object.entries(schemas)) {
  const data = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' });
  writeFileSync('schemas/' + name + '.json', JSON.stringify(data, null, 2) + '\n');
}
for (const item of readdirSync('dist', { withFileTypes: true, recursive: true })) {
  if (!item.isFile() || !item.name.endsWith('.js')) continue;
  const file = join(item.parentPath, item.name);
  if (!existsSync(join('src', relative('dist', file)).replace(/\.js$/, '.ts'))) {
    rmSync(file);
    rmSync(file.replace(/\.js$/, '.d.ts'), { force: true });
  }
}
