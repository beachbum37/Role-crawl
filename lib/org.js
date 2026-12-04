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

/** Ids above you (your management chain) and a test for "reports up to you". */
export function chains(nodes, meId) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const above = new Set();
  for (let p = byId.get(meId); p?.reports_to && !above.has(p.reports_to); p = byId.get(p.reports_to)) above.add(p.reports_to);
  const isBelow = (id) => {
    const seen = new Set();
    for (let p = byId.get(id); p?.reports_to && !seen.has(p.id); p = byId.get(p.reports_to)) {
      if (p.reports_to === meId) return true;
      seen.add(p.id);
    }
    return false;
  };
  return { above, isBelow };
}

/** Direction of a message from you to `p`. */
export function direction(p, me, scores, ch) {
  if (p.external) return 'external';
  if (ch.above.has(p.id)) return 'upward';
  if (ch.isBelow(p.id)) return 'downward';
  // Outside your reporting line, a clearly more senior title reads as upward;
  // a junior title is a peer, not a report (downward is only your own line).
  const a = scores.get(p.id), b = scores.get(me.id);
  if (a == null || b == null) return 'unknown';
  if (a - b >= 10) return 'upward';
  return 'peer';
}

/** Effective department: your own, else your manager's (inherited), else none. */
export function department(p, byId) {
  const seen = new Set();
  for (let x = p; x && !seen.has(x.id); x = byId.get(x.reports_to)) {
    if (x.department) return { name: x.department, inherited: x !== p };
    seen.add(x.id);
  }
  return { name: null, inherited: false };
}

/** Full org picture for a set of people plus you. */
export function orgPicture(me, people, orgCfg = {}) {
  const nodes = [me, ...people];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const scores = seniority(nodes, orgCfg);
  const ch = chains(nodes, me.id);
  const info = new Map();
  for (const n of nodes) {
    const dep = n.external ? { name: null, inherited: false } : department(n, byId);
    info.set(n.id, { seniority: scores.get(n.id) ?? null, direction: n.id === me.id ? 'me' : direction(n, me, scores, ch), department: dep.name, dept_inherited: dep.inherited });
  }
  return info;
}
