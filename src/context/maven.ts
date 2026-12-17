// Read only literal project and direct dependency coordinates. Never follow a
// relativePath, resolve properties, load a DTD or consult a Maven installation.
type Fields = Map<string, { value: string; line: number }>;
type Coordinate = { key: string; line: number };
type Pom = { module?: Coordinate; dependencies: Coordinate[] };

function coordinate(fields: Fields): Coordinate | undefined {
  const group = fields.get('groupId')?.value;
  const id = fields.get('artifactId');
  const version = fields.get('version')?.value;
  const literal = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/;
  if (
    !group ||
    !id ||
    !version ||
    ![group, id.value, version].every((v) => literal.test(v)) ||
    /^(?:LATEST|RELEASE)$/i.test(version)
  )
    return;
  return { key: [group, id.value, version].join(':'), line: id.line };
}

export function readPom(text: string, gaps: Set<string>): Pom | undefined {
  const project: Fields = new Map(),
    parent: Fields = new Map();
  const dependencies: Fields[] = [];
  const stack: string[] = [];
  let line = 1,
    start = 0,
    seen = false;
  // Consume every byte, including ignored sections. An unterminated comment or
  // an unfamiliar construct invalidates the whole file, even after a match.
  const token =
    /<!--(?:[^-]|-(?!-))*-->|<\?xml\s+[^?]*\?>|<\/(\w[\w.-]*)\s*>|<([\w.-]+)((?:\s+[\w.:-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/gy;
  let field: Fields | undefined;
  let name = '',
    value = '',
    at = 0;
  while (start < text.length) {
    const match = token.exec(text);
    if (!match) return;
    const [raw, close, open, attrs, slash] = match;
    start = token.lastIndex;
    const here = line;
    line += raw.split('\n').length - 1;
    if (raw.startsWith('<!--')) continue;
    if (raw.startsWith('<?')) {
      if (seen) return;
      continue;
    }
    if (close) {
      if (stack.pop() !== close) return;
      if (field) {
        field.set(name, { value: value.trim(), line: at });
        field = undefined;
      }
    } else if (open) {
      if (field || stack.length >= 48) return;
      if (!stack.length) {
        if (seen || open !== 'project') return;
        seen = true;
      }
      const namespace = attrs?.match(/\sxmlns\s*=\s*["']([^"']*)["']/);
      if (namespace && namespace[1] !== 'http://maven.apache.org/POM/4.0.0') return;
      const path = stack.join('/');
      if (path === 'project/dependencies' && open === 'dependency') dependencies.push(new Map());
      if (
        ['groupId', 'artifactId', 'version', 'scope', 'classifier', 'type', 'packaging'].includes(
          open,
        )
      ) {
        const target =
          path === 'project'
            ? project
            : path === 'project/parent'
              ? parent
              : path === 'project/dependencies/dependency'
                ? dependencies.at(-1)
                : undefined;
        if (target) {
          if (target.has(open) || slash) return;
          field = target;
          name = open;
          value = '';
          at = here;
        }
      }
      if (!slash) stack.push(open);
    } else if (field) value += raw;
    else if (!stack.length && raw.trim()) return;
  }
  if (!seen || stack.length) return;
  for (const key of ['groupId', 'version']) {
    const fallback = parent.get(key);
    if (fallback && !project.has(key)) project.set(key, fallback);
  }
  const module = coordinate(project);
  if (!module) return;
  const result: Pom = { dependencies: [] };
  if ((project.get('packaging')?.value ?? 'jar') === 'jar') result.module = module;
  const direct = new Map<string, Coordinate | null>();
  for (const dep of dependencies) {
    if (
      (dep.get('scope')?.value ?? 'compile') !== 'compile' ||
      (dep.get('type')?.value ?? 'jar') !== 'jar' ||
      dep.has('classifier')
    )
      continue;
    const id = coordinate(dep);
    const key = dep.get('groupId')?.value + ':' + dep.get('artifactId')?.value;
    if (!id || direct.has(key)) {
      gaps.add('Maven 直接依赖坐标缺失、重复或需动态解析，请核对实际构建。');
      direct.set(key, null);
    } else direct.set(key, id);
  }
  for (const entry of direct.values()) if (entry) result.dependencies.push(entry);
  return result;
}
