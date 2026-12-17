/** Shared draft planning only; no inference, persistence or execution. Kept self-contained
 * so the exact tested function can also be embedded in the CSP-bound browser script. */
export function planScenarioTargets(
  scenarios: {
    id: string;
    target?: Partial<Record<'identity' | 'revision' | 'environment' | 'dataIdentity', string>>;
  }[],
  selected: string[],
  patch: Partial<Record<'identity' | 'revision' | 'environment' | 'dataIdentity', string>>,
  replace = false,
) {
  const keys = ['identity', 'revision', 'environment', 'dataIdentity'] as const;
  const ids = new Set(scenarios.map((s) => s.id));
  if (ids.size !== scenarios.length || new Set(selected).size !== selected.length)
    throw new Error('Duplicate scenario identity');
  if (selected.some((id) => !ids.has(id))) throw new Error('Selected scenario no longer exists');
  const chosen = new Set(selected);
  return scenarios
    .filter((s) => chosen.has(s.id))
    .map((s) => {
      const before = Object.fromEntries(
        keys.map((key) => [key, (s.target?.[key] || '').trim()]),
      ) as Record<(typeof keys)[number], string>;
      const after = { ...before };
      const changed: (typeof keys)[number][] = [];
      for (const key of keys) {
        const value = (patch[key] || '').trim();
        if (value && (replace || !before[key]) && value !== before[key]) {
          after[key] = value;
          changed.push(key);
        }
      }
      return { id: s.id, before, after, changed, missing: keys.filter((key) => !after[key]) };
    });
}
