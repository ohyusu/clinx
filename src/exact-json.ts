// Validate syntax first. The resulting values alone cannot reveal duplicate
// members or whether two distinct wire numbers became the same JS number.
function decimal(raw: string) {
  const [value, exp = '0'] = raw.toLowerCase().split('e');
  const [whole, fraction = ''] = value!.replace(/^-/, '').split('.');
  const digits = (whole + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const significant = digits.replace(/0+$/, '');
  return [
    raw.startsWith('-') ? '-' : '',
    significant,
    Number(exp) - fraction.length + digits.length - significant.length,
  ].join('/');
}
export function exactJson(text: string): unknown {
  const value: unknown = JSON.parse(text);
  const frames: Set<string>[] = [];
  const invalid = () => new SyntaxError('Ambiguous JSON data');
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]]|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)) {
    const token = match[0];
    if (token === '[' || token === '{') {
      if (frames.length >= 128) throw invalid();
      frames.push(new Set());
    } else if (token === ']' || token === '}') frames.pop();
    else if (token.startsWith('"')) {
      if (!/^\s*:/.test(text.slice(match.index! + token.length))) continue;
      const frame = frames.at(-1);
      const name = JSON.parse(token) as string;
      if (!frame || frame.has(name)) throw invalid();
      frame.add(name);
    } else {
      const n = Number(token);
      if (
        !Number.isFinite(n) ||
        (Number.isInteger(n) && !Number.isSafeInteger(n)) ||
        decimal(token) !== decimal(String(n))
      )
        throw invalid();
    }
  }
  return value;
}
