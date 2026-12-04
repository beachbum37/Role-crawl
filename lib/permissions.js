// Permission check: what Relay may do for a person's trust group and an action.
export const LEVELS = ['approve', 'draft_only', 'never'];

export function groups(pcfg) {
  return Object.entries(pcfg.groups ?? {}).map(([id, g]) => ({ id, label: g.label ?? id }));
}

/**
 * Decide a proposed outward action.
 * Returns { level, group, rule } where rule is the human-readable permission applied.
 * Anything not configured falls back to draft_only: the safe default.
 */
export function check(pcfg, person, action) {
  const groupId = person?.trust_group && pcfg.groups?.[person.trust_group] ? person.trust_group : (pcfg.default_group ?? 'unknown');
  const g = pcfg.groups?.[groupId] ?? {};
  const level = LEVELS.includes(g[action]) ? g[action] : 'draft_only';
  return { level, group: groupId, rule: `${g.label ?? groupId}: ${action} = ${level}` };
}
