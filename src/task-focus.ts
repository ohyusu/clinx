/** Default navigation context, never a change to task mode or execution authority.
 * Kept self-contained because the overview also embeds it in the browser. */
export function continuationFocus(
  mode?: string,
  recorded?: string,
): 'discover' | 'contract' | 'build' | 'verify' | 'learn' {
  if (
    recorded === 'discover' ||
    recorded === 'contract' ||
    recorded === 'build' ||
    recorded === 'verify' ||
    recorded === 'learn'
  )
    return recorded;
  switch (mode) {
    case 'design':
      return 'contract';
    case 'implementation':
      return 'build';
    case 'review':
      return 'verify';
    default:
      return 'discover';
  }
}
