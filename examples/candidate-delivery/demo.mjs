import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCandidateFlow } from './test/flow.mjs';

const directory = await mkdtemp(join(tmpdir(), 'clinx-candidate-example-'));
const result = await runCandidateFlow(directory);
process.stdout.write(
  JSON.stringify(
    {
      directory,
      builds: { a: result.a.manifest.id, b: result.b.manifest.id },
      history: result.history.map(({ name, observation, behavior }) => ({
        name,
        relationship: observation.relationship,
        businessCheck: behavior.outcome,
        acceptance: observation.businessAcceptance,
      })),
      services: 'stopped',
    },
    null,
    2,
  ) + '\n',
);
