import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile, chmod } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';

export const skillPath = 'skills/fixture-review';
export const entryText = (version = 1) =>
  [
    '---',
    'name: fixture-review',
    'description: >-',
    '  Review the fixed fixture',
    '  boundary before making a change.',
    'license: Apache-2.0',
    'compatibility: Node.js is needed only if a user runs the optional script.',
    'metadata:',
    '  version: "1.0"',
    '---',
    '',
    '# Fixture method ' + version,
    'Read [the guide](references/guide.md).',
    'Optional: use scripts/check.mjs only with separate permission.',
    '',
  ].join('\r\n');
export const guideText = (version = 1) => '# Original guide ' + version + '\n';
export const fixtureScript = 'throw new Error("fixture script must not run");\n';
export const asset = Buffer.from([0, 255, 128, 10]);

export async function newGitFixture(parent = tmpdir(), format = 'sha1') {
  const repository = await realpath(await mkdtemp(join(parent, 'clinx-git-package-')));
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Fixture author',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture author',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
  });
  const git = (...args) => {
    const result = spawnSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.fsmonitor=false',
        ...args,
      ],
      { cwd: repository, env, encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(result.status, 0, result.stderr || result.error?.message || args.join(' '));
    return result.stdout.trim();
  };
  const put = async (path, bytes) => {
    const p = join(repository, path);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bytes);
    return p;
  };
  const save = async (version) => {
    await put(skillPath + '/SKILL.md', entryText(version));
    await put(skillPath + '/references/guide.md', guideText(version));
    await chmod(await put(skillPath + '/scripts/check.mjs', fixtureScript), 0o755);
    await put(skillPath + '/assets/example.bin', asset);
    await put(skillPath + '/LICENSE', 'Fixture license notice; original test material.\n');
  };
  git('init', '-q', '--object-format=' + format);
  await save(1);
  git('add', '.');
  git('commit', '-qm', 'Fixture version one');
  const v1 = git('rev-parse', 'HEAD'),
    tree1 = git('rev-parse', v1 + ':' + skillPath);
  await save(2);
  git('add', '.');
  git('commit', '-qm', 'Fixture version two');
  const v2 = git('rev-parse', 'HEAD');
  await put(skillPath + '/SKILL.md', 'uncommitted working copy is not the selected package');
  return {
    repository,
    git,
    put,
    save,
    v1,
    v2,
    tree1,
    readWorking: () => readFile(join(repository, skillPath, 'SKILL.md'), 'utf8'),
  };
}
