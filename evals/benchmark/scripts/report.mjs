#!/usr/bin/env node
import { realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { aggregateResults } from './aggregate-core.mjs';
import { renderBenchmarkReport } from './report-html.mjs';

const usage = `Usage:
  node evals/benchmark/scripts/report.mjs RESULTS --json
  node evals/benchmark/scripts/report.mjs RESULTS --html OUTPUT [--locale en|zh-CN]

Reads existing run-plan.json and planned result files; no agent, grader or candidate runs.
JSON is written to stdout only. HTML is a new offline file outside the experiment directory.
The output parent must already exist. Existing files and experiment-directory aliases are refused.
`;

function options(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) return null;
  const [directory, ...flags] = args;
  if (!directory || directory.startsWith('-')) throw new Error(usage);
  let format = null,
    output = null,
    locale = 'en',
    localeSeen = false;
  for (let index = 0; index < flags.length; index++) {
    const flag = flags[index];
    if (flag === '--json') {
      if (format) throw new Error('Choose --json or --html once.\n' + usage);
      format = 'json';
    } else if (flag === '--html') {
      if (format || !flags[index + 1] || flags[index + 1].startsWith('--'))
        throw new Error('Provide one --html output path.\n' + usage);
      format = 'html';
      output = flags[++index];
    } else if (flag === '--locale') {
      if (localeSeen || !['en', 'zh-CN'].includes(flags[index + 1]))
        throw new Error('Choose --locale en or --locale zh-CN once.\n' + usage);
      localeSeen = true;
      locale = flags[++index];
    } else throw new Error('Unknown report option: ' + flag + '\n' + usage);
  }
  if (localeSeen && format !== 'html') throw new Error('--locale is only used with --html.');
  return { directory: resolve(directory), format: format ?? 'json', output, locale };
}

function within(root, path) {
  const value = relative(root, path);
  return !value || (value !== '..' && !value.startsWith('..' + sep) && !isAbsolute(value));
}

async function outsideExperiment(directory, output) {
  const root = await realpath(directory),
    rootStat = await stat(root),
    requested = resolve(output);
  if (!rootStat.isDirectory()) throw new Error('The selected results path must be a directory.');
  const fail = () => {
    throw new Error('HTML output must be outside the experiment directory, including aliases.');
  };
  // Reject a lexical child even if a nested link happens to point outside the experiment.
  if (within(directory, requested) || within(root, requested)) fail();
  const parent = await realpath(dirname(requested)),
    target = join(parent, basename(requested));
  if (within(root, target)) fail();
  // File identity catches case aliases and other directory aliases beyond path spelling.
  for (let current = parent; ; current = dirname(current)) {
    const info = await stat(current);
    if (info.dev === rootStat.dev && info.ino === rootStat.ino) fail();
    if (dirname(current) === current) break;
  }
  return target;
}

try {
  const selected = options(process.argv.slice(2));
  if (!selected) console.log(usage);
  else {
    const output =
      selected.format === 'html'
        ? await outsideExperiment(selected.directory, selected.output)
        : null;
    const report = await aggregateResults(selected.directory);
    if (selected.format === 'json') console.log(JSON.stringify(report, null, 2));
    else {
      await writeFile(output, renderBenchmarkReport(report, selected.locale), {
        flag: 'wx',
        mode: 0o600,
      });
      console.log(
        JSON.stringify({ path: output, purpose: report.purpose, planned: report.planned }),
      );
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
