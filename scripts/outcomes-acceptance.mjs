import { outcomesCommand } from '../dist/outcomes/commands.js';
const report = await outcomesCommand(['check', ...process.argv.slice(2)]);
console.log(JSON.stringify(report, null, 2));
if (report.verdict !== 'passed') process.exitCode = 1;
