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
export function check(pcfg, person, action, dir = null, orgCfg = {}) {
  const groupId = person?.trust_group && pcfg.groups?.[person.trust_group] ? person.trust_group : (pcfg.default_group ?? 'unknown');
  const g = pcfg.groups?.[groupId] ?? {};
  const byGroup = LEVELS.includes(g[action]) ? g[action] : 'draft_only';
  if (!dir) return { level: byGroup, group: groupId, rule: `${g.label ?? groupId}: ${action} = ${byGroup}` };
  // The stricter of the trust group's rule and the direction rule applies.
  const d = orgCfg.direction?.[dir]?.[action];
  const byDir = LEVELS.includes(d) ? d : 'approve';
  const level = LEVELS.indexOf(byDir) > LEVELS.indexOf(byGroup) ? byDir : byGroup;
  return { level, group: groupId, direction: dir, rule: `${g.label ?? groupId} · ${dir}: ${action} = ${level}` };
}
