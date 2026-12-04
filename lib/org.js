// Org structure: departments, seniority from titles and reporting lines, and the
// direction of a message relative to you (upward, peer, downward, external).

const cache = new Map();
const re = (s) => { if (!cache.has(s)) cache.set(s, new RegExp(s, 'i')); return cache.get(s); };

/** Seniority implied by a job title, or null. */
export function titleLevel(title, orgCfg = {}) {
  if (!title) return null;
  for (const r of orgCfg.title_levels ?? []) if (re(r.match).test(title)) return Number(r.level);
  return null;
}

/**
 * Seniority score per person. Starts from a manual level, else the title; then
 * reporting lines win: a manager always ranks above their reports.
 * nodes: [{id, role, level, reports_to, external}]
 */
export function seniority(nodes, orgCfg = {}) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const s = new Map(nodes.map((n) => [n.id, n.level ?? titleLevel(n.role, orgCfg)]));
  for (let pass = 0; pass < nodes.length + 1; pass++) {
    let changed = false;
    for (const n of nodes) {
      const m = n.reports_to && !n.external ? byId.get(n.reports_to) : null;
      if (!m) continue;
      const a = s.get(n.id), b = s.get(m.id);
      if (b == null && a != null) { s.set(m.id, a + 10); changed = true; }
      else if (a == null && b != null) { s.set(n.id, b - 10); changed = true; }
      else if (a != null && b != null && a >= b) { s.set(n.id, b - 1); changed = true; }
    }
    if (!changed) break;
  }
  return s;
}

/** Effective department: your own, else your manager's (from Relay's guess), else none. */
export function department(p, byId) {
  const seen = new Set();
  for (let x = p; x && !seen.has(x.id); x = byId.get(x.reports_to)) {
    if (x.department) return x.department;
    seen.add(x.id);
  }
  return null;
}

/**
 * The org as ordered lists: one per department, plus Outside. Order is the
 * reporting sequence: higher in a list = more senior. People you have placed keep
 * their position (rank); the rest are slotted by seniority from titles and guesses.
 * Returns { lists: [{ department, outside, people: [id...] }], info: Map(id -> {...}) }.
 */
export function orgPicture(me, people, orgCfg = {}) {
  const nodes = [me, ...people];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const scores = seniority(nodes, orgCfg);
  const groups = new Map();
  for (const n of nodes) {
    const key = n.external && !n.is_me ? '\u0002out' : department(n, byId) ?? '';
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const rankOf = (n) => (n.rank ?? null);
  const lists = [...groups.entries()].map(([key, list]) => ({
    department: key === '\u0002out' || key === '' ? null : key,
    outside: key === '\u0002out',
    people: list.slice().sort((a, b) => {
      const ra = rankOf(a), rb = rankOf(b);
      if (ra != null && rb != null) return ra - rb;
      if (ra != null || rb != null) return ra != null ? -1 : 1;
      return (scores.get(b.id) ?? -1) - (scores.get(a.id) ?? -1) || a.name.localeCompare(b.name);
    }).map((n) => n.id),
  }));
  const mine = lists.find((l) => l.people.includes(me.id));
  // Your list first, then departments A-Z, then no department, then Outside.
  lists.sort((a, b) => (a === mine ? -1 : b === mine ? 1 : a.outside - b.outside || (a.department == null) - (b.department == null) || String(a.department).localeCompare(String(b.department))));
  const info = new Map();
  for (const l of lists) l.people.forEach((id, index) => info.set(id, { department: l.department, outside: l.outside, index }));
  const myLevel = titleLevel(me.role, orgCfg);
  for (const n of nodes) {
    const i = info.get(n.id);
    let dir;
    if (n.id === me.id) dir = 'me';
    else if (i.outside) dir = 'external';
    else if (i.department != null && i.department === info.get(me.id).department) dir = i.index < info.get(me.id).index ? 'upward' : 'downward';
    else {
      // Another department: only a clearly more senior title reads as upward.
      const lv = titleLevel(n.role, orgCfg);
      dir = lv == null || myLevel == null ? 'unknown' : lv - myLevel >= 10 ? 'upward' : 'peer';
    }
    info.set(n.id, { ...i, seniority: scores.get(n.id) ?? null, direction: dir });
  }
  return { lists, info };
}
