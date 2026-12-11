// Phone access: who may reach Relay from another device, pairing, and the phone's view model.
// Off unless `phone.enabled: true` in config/relay.yaml. Requests from the PC itself
// (loopback + a localhost Host) never need a token; every other request must come from an
// allowed network, name an IP address or a host you listed, and carry a paired phone's cookie.
import crypto from 'node:crypto';
import os from 'node:os';

export const REVIEW_TYPE = 'Projects at Review';
export const COOKIE = 'relay_phone';
export const WEEK_COLORS = ['#00a86b', '#d6336c', '#b07800', '#2563eb', '#7c3aed', '#ea580c'];

export function phoneConfig(relayCfg = {}) {
  const p = relayCfg.phone ?? {};
  const allow = p.allow === 'lan' ? 'lan' : 'tailscale';
  const hosts = (Array.isArray(p.hosts) ? p.hosts : []).map((h) => String(h).trim().toLowerCase()).filter(Boolean);
  return { enabled: p.enabled === true, allow, hosts };
}

const v4 = (a) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return n.some((x) => x > 255) ? null : ((n[0] << 24) >>> 0) + (n[1] << 16) + (n[2] << 8) + n[3];
};
const inV4 = (ip, base, bits) => { const a = v4(ip), b = v4(base); return a !== null && ((a ^ b) >>> (32 - bits)) === 0; };
/** '::ffff:100.1.2.3' → '100.1.2.3'; lower case. */
export const normAddr = (a) => String(a ?? '').toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');

export function isLoopback(addr) {
  const a = normAddr(addr);
  return a === '::1' || inV4(a, '127.0.0.0', 8);
}
const isTailscale = (a) => inV4(a, '100.64.0.0', 10) || a.startsWith('fd7a:115c:a1e0:');
const isLan = (a) => inV4(a, '10.0.0.0', 8) || inV4(a, '172.16.0.0', 12) || inV4(a, '192.168.0.0', 16) || /^f[cd][0-9a-f]{2}:/.test(a) || a.startsWith('fe80:');

/** May a device at this address reach Relay at all? Tailscale only, unless allow is 'lan'. */
export function peerAllowed(addr, allow = 'tailscale') {
  const a = normAddr(addr);
  return isTailscale(a) || (allow === 'lan' && isLan(a));
}

/** The Host header must be an IP address or a name you listed (stops DNS rebinding). */
export function hostAllowed(host, hosts = []) {
  const h = String(host ?? '').toLowerCase().replace(/:\d+$/, '');
  if (v4(h) !== null) return true;
  if (/^\[[0-9a-f:.]+\]$/.test(h)) return true;
  return hosts.includes(h);
}

/** What kind of network card an adapter name suggests. Virtual and VPN cards come last: a phone can't reach them. */
export function adapterKind(name) {
  const n = String(name ?? '');
  if (/tailscale/i.test(n)) return 'tailscale';
  if (/vpn|vethernet|virtual|hyper-v|wsl|vmware|virtualbox|tap|tun|wireguard|zscaler|globalprotect|pangp|anyconnect|cisco|fortinet|forticlient|azure|vnet|docker|loopback/i.test(n)) return 'virtual';
  if (/wi-?fi|wlan|wireless|^wl/i.test(n)) return 'wifi';
  if (/ethernet|^eth|^en\d/i.test(n)) return 'wired';
  return 'other';
}
const KIND_ORDER = { tailscale: 0, wifi: 1, wired: 2, other: 3, virtual: 4 };

/** Addresses on this PC a phone could open: Wi-Fi first, VPN and virtual cards last. */
export function addresses(allow = 'tailscale', nets = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(nets)) for (const n of list ?? []) {
    if (n.family !== 'IPv4' && n.family !== 4) continue;
    if (!peerAllowed(n.address, allow)) continue;
    const ts = isTailscale(n.address);
    out.push({ address: n.address, tailscale: ts, adapter: name, kind: ts ? 'tailscale' : adapterKind(name) });
  }
  return out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

export const newToken = () => crypto.randomBytes(32).toString('hex');
export const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/**
 * One six-digit code at a time, shown on the PC. It lasts 15 minutes and dies after
 * five wrong tries, so it can't be guessed over the network.
 */
export function createPairing({ now = () => Date.now(), ttlMs = 15 * 60e3, maxTries = 5 } = {}) {
  let cur = null;
  return {
    issue() {
      cur = { code: String(crypto.randomInt(0, 1e6)).padStart(6, '0'), expires: now() + ttlMs, tries: 0 };
      return { code: cur.code, expires: cur.expires };
    },
    current() { return cur && cur.expires > now() ? { code: cur.code, expires: cur.expires } : null; },
    check(code) {
      if (!cur || cur.expires <= now()) return false;
      const given = Buffer.from(String(code ?? '').replace(/\D/g, '').padEnd(6, 'x').slice(0, 6));
      if (crypto.timingSafeEqual(given, Buffer.from(cur.code))) { cur = null; return true; }
      if (++cur.tries >= maxTries) cur = null;
      return false;
    },
  };
}

// ---------- the phone's view ----------
const GREY = '#6b7280';

/**
 * Everything the phone page shows, from the same data as the desktop:
 * the top three priorities as sequences, and every open task grouped by work type.
 * Routines that an agent runs (`runs_as`) wait under Projects at Review.
 */
export function phoneView({ today, sessions = [], checkedOff = [] }) {
  const projColor = Object.fromEntries((today.projects ?? []).map((p) => [p.name, p.color]));
  const names = (today.projects ?? []).map((p) => p.name);
  const projectOf = (item) => item.project || names.find((n) => n.toLowerCase() === String(item.text ?? '').trim().toLowerCase()) || null;

  const pri = (today.priorities?.items ?? []).slice(0, 3).map((p, i) => {
    const project = projectOf(p);
    return { n: i + 1, text: p.text, project, color: p.color || projColor[project] || WEEK_COLORS[i] };
  });
  const colorOf = Object.fromEntries(pri.filter((p) => p.project).map((p) => [p.project, p.color]));

  const task = (x, done) => ({
    kind: x.kind, id: x.id, period: x.period ?? null, title: x.title, project: x.project,
    type: x.runs_as ? REVIEW_TYPE : (x.type || 'Analysis'), runs_as: x.runs_as ?? null,
    status: x.st?.l ?? null, late: x.st?.k === 'late', done,
    color: colorOf[x.project] ?? GREY, top: x.project in colorOf,
  });
  const open = (today.open ?? []).map((x) => task(x, false));
  const done = (today.done ?? []).map((x) => task(x, true));

  const sessionsFor = (project) => sessions
    .filter((s) => s.included && s.project === project)
    .sort((a, b) => String(b.lastMoved).localeCompare(String(a.lastMoved)))
    .slice(0, 3)
    .map((s) => ({ id: s.id, title: s.title, source: s.source === 'claude-code' ? 'Claude Code' : 'claude.ai', url: s.url ?? null, resumable: !!s.resumable, when: s.lastMoved ?? null }));

  const sequences = pri.map((p) => {
    const steps = open.filter((t) => t.project === p.project && t.type !== REVIEW_TYPE);
    const [first, ...rest] = steps;
    return { ...p, left: steps.length, primary: first ? { ...first, sessions: sessionsFor(p.project) } : null, steps: rest };
  });

  const typeNames = [...new Set([...(today.types ?? []), ...open.map((t) => t.type).filter((t) => t !== REVIEW_TYPE)])];
  const byType = (name) => [...open, ...done].filter((t) => t.type === name)
    .sort((a, b) => Number(a.done) - Number(b.done) || Number(b.top) - Number(a.top));
  const workTypes = [...typeNames, REVIEW_TYPE].map((name) => {
    const items = byType(name);
    return { name, open: items.filter((t) => !t.done).length, colors: [...new Set(items.filter((t) => !t.done).map((t) => t.color))], items };
  });

  return {
    label: today.label, week: today.priorities?.week ?? null,
    askPriorities: !!today.askPriorities,
    priorities: pri, sequences, workTypes, checkedOff,
    // For the Monday check-in: last week's list as the starting point.
    checkin: {
      items: (today.priorities?.items ?? []).slice(0, 3).map((p, i) => ({ project: projectOf(p) ?? '', text: p.text, color: p.color || projColor[projectOf(p)] || WEEK_COLORS[i] })),
      projects: (today.projects ?? []).filter((p) => p.name !== 'Other').map((p) => ({ name: p.name, color: p.color })),
      colors: WEEK_COLORS,
    },
  };
}
