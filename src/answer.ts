// Validate enough of a unified text diff to display a reviewable change.
// Never open named paths or pass this user-supplied text to a patch program.
export function isReviewDiff(text: string): boolean {
  if (
    text.length > 32768 ||
    /[\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|\r(?!\n)/u.test(
      text,
    )
  )
    return false;
  const lines = text.split(/\r?\n/u);
  if (lines.at(-1) === '') lines.pop();
  let index = 0;
  while (index < lines.length) {
    if (/^diff --git \S.+/u.test(lines[index] ?? '')) {
      index++;
      while (
        /^(?:index [a-f0-9]+\.\.[a-f0-9]+(?: \d+)?|(?:new file|deleted file|old|new) mode \d+)$/iu.test(
          lines[index] ?? '',
        )
      )
        index++;
    }
    if (!/^--- \S/u.test(lines[index++] ?? '') || !/^\+\+\+ \S/u.test(lines[index++] ?? ''))
      return false;
    let changed = false;
    while (lines[index]?.startsWith('@@')) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/u.exec(lines[index++]!);
      if (!header) return false;
      let before = Number(header[2] ?? 1),
        after = Number(header[4] ?? 1);
      if (!before && !after) return false;
      while (before || after) {
        const marker = lines[index++]?.[0];
        if (marker === ' ') {
          before--;
          after--;
        } else if (marker === '-') {
          before--;
          changed = true;
        } else if (marker === '+') {
          after--;
          changed = true;
        } else return false;
        if (before < 0 || after < 0) return false;
        if (lines[index] === '\\ No newline at end of file') index++;
      }
    }
    if (!changed) return false;
  }
  return index > 0;
}
