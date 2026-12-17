// Recognize a local, same-origin URL only when it is actually consumed.
// This intentionally covers a short straight-line idiom, not general JS flow.
// Stop at unknown statements, changes to the target or a scope boundary.
const literal =
  /new\s+URL\s*\(\s*(?<quote>["'`])(\/(?!\/)[^"'`$\s\\]{1,192})\k<quote>\s*,\s*(?:(?:window|globalThis|document)\.)?location\.(?:origin|href)\s*\)/;
const declaration = new RegExp(
  '^\\s*const\\s+([A-Za-z_$][\\w$]{0,63})(?:\\s*:\\s*URL)?\\s*=\\s*' +
    literal.source +
    '\\s*;?\\s*$',
);
const consumer =
  /^\s*(?:(?:return|yield)\s+|(?:const|let)\s+[A-Za-z_$][\w$]{0,63}\s*=\s*)?(?:await\s+)?(?:window\.|globalThis\.)?fetch\s*\(\s*/;
const parameter =
  /^\s*(?:if\s*\([^(){};]{1,120}\)\s*)?([A-Za-z_$][\w$]{0,63})\.searchParams\.(?:append|set|delete|sort)\s*\([^(){};=]*\)\s*;?\s*$/;
const target = /^([A-Za-z_$][\w$]{0,63})(?:\.(?:href|toString\(\)))?\s*[,)]/;

export function localRequestReader() {
  let pending: { id: string; path: string; line: number; conditional?: number } | undefined;
  return (raw: string, line: number) => {
    const previous = pending && line - pending.line <= 20 ? pending : undefined;
    pending = undefined;
    if (raw.length > 1600) return;
    if (!raw.trim() || /^\s*\/\//.test(raw)) {
      pending = previous;
      return;
    }
    const match = declaration.exec(raw);
    if (match) {
      pending = { id: match[1]!, path: match[3]!, line };
      return;
    }
    if (previous && raw.includes('.searchParams.')) {
      // Permit simple primitive conversions, never an arbitrary helper call.
      const flat = raw.replace(
        /\b(?:String|Number|Boolean)\(\s*([A-Za-z_$][\w$]{0,63})\s*\)/g,
        '$1',
      );
      if (parameter.exec(flat)?.[1] === previous.id && !/(^|[^!=<>])=(?!=)/.test(flat)) {
        pending = previous;
        if (/^\s*if\b/.test(flat)) pending.conditional = line;
      }
      return;
    }
    const start = consumer.exec(raw);
    if (!start) return;
    const arg = raw.slice(start[0].length);
    if (previous && target.exec(arg)?.[1] === previous.id) return previous;
    const direct = literal.exec(arg);
    if (direct?.index === 0 && /^\s*[,)]/.test(arg.slice(direct[0].length)))
      return { path: direct[2]!, line, conditional: undefined };
    return;
  };
}
