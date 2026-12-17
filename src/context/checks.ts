import { posix } from 'node:path';
import type { SourceFile } from '../workspace.js';

export interface CheckSuggestion {
  source: string;
  origin: string;
  originDigest: string;
  cwd: string;
  argv: string[];
  readiness: 'unknown';
}
const managerByLock: Record<string, string> = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
  'bun.lock': 'bun',
};
export function checkSuggestions(files: SourceFile[], gaps: Set<string>) {
  const checks: CheckSuggestion[] = [];
  const names = new Set(files.map((f) => f.source + '/' + f.path));
  for (const f of files) {
    const cwd = posix.dirname(f.path);
    const add = (...argv: string[]) => {
      if (checks.length >= 120) {
        gaps.add('检查建议已达到数量上限。');
        return;
      }
      checks.push({
        source: f.source,
        cwd,
        argv,
        origin: f.path,
        originDigest: f.digest,
        readiness: 'unknown',
      });
    };
    switch (posix.basename(f.path)) {
      case 'package.json': {
        try {
          const manifest: unknown = JSON.parse(f.text);
          if (!manifest || Array.isArray(manifest) || typeof manifest !== 'object')
            throw new Error();
          const { scripts, packageManager } = manifest as Record<string, unknown>;
          if (scripts === undefined) break;
          if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) throw new Error();
          const managers = new Set(
            Object.entries(managerByLock)
              .filter(([name]) => names.has(f.source + '/' + posix.join(cwd, name)))
              .map(([, manager]) => manager),
          );
          if (typeof packageManager === 'string') {
            const declared = packageManager.match(/^(npm|pnpm|yarn|bun)@/)?.[1];
            if (!declared) {
              gaps.add(f.source + '/' + f.path + ' 未识别包管理器。');
              break;
            }
            managers.add(declared);
          }
          if (managers.size > 1) {
            gaps.add(f.source + '/' + f.path + ' 的包管理器信息冲突。');
            break;
          }
          const manager = Array.from(managers)[0] ?? 'npm';
          for (const [name, script] of Object.entries(scripts)) {
            if (typeof script !== 'string' || !script.trim() || /no test specified/i.test(script))
              continue;
            if (/^(?:check|test|lint|verify|typecheck|build)(?::[\w.-]{1,64})?$/.test(name))
              add(manager, 'run', name);
          }
        } catch {
          gaps.add(f.source + '/' + f.path + ' 清单不完整，无法建议脚本。');
        }
        break;
      }
      case 'pom.xml':
        if (/<project\b/.test(f.text) && /<\/project>/.test(f.text)) add('mvn', 'test');
        else gaps.add(f.source + '/' + f.path + ' 未识别完整的 Maven 项目。');
        break;
      case 'build.gradle':
      case 'build.gradle.kts':
        add('gradle', 'test');
        break;
      case 'Cargo.toml':
        if (/^\s*\[(package|workspace)\]/m.test(f.text)) add('cargo', 'test');
        break;
      case 'go.mod':
        if (/^module\s+\S+/m.test(f.text)) add('go', 'test', './...');
        break;
      case 'pyproject.toml':
        if (/\[tool\.pytest\.|\bpytest\b/.test(f.text)) add('python', '-m', 'pytest');
        break;
      case 'Makefile':
        for (const target of f.text.matchAll(/^(test|check|verify):/gm)) add('make', target[1]!);
        break;
    }
  }
  return checks;
}
