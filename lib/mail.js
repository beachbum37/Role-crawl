// Mail -> tasks. Reads messages (never changes them) and decides which deserve a task:
// mail from someone senior to you, or from a client. One task per thread.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { titleLevel } from './org.js';
import { expandHome } from './config.js';

// ---------- .eml reading (enough of RFC 5322 / MIME for plain-text bodies) ----------

function decodeWords(s) {
  return String(s ?? '').replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=\s*(?==\?)?/g, (_, cs, enc, txt) => {
    const bytes = enc.toUpperCase() === 'B' ? Buffer.from(txt, 'base64')
      : Buffer.from(txt.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
    try { return new TextDecoder(cs.toLowerCase()).decode(bytes); } catch { return bytes.toString('utf8'); }
  });
}

function splitHead(raw) {
  const i = raw.search(/\r?\n\r?\n/);
  const head = i < 0 ? raw : raw.slice(0, i);
  const body = i < 0 ? '' : raw.slice(i).replace(/^\r?\n\r?\n/, '');
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = line.match(/^([^:\s]+):\s*(.*)$/);
    if (m) headers[m[1].toLowerCase()] ??= m[2];
  }
  return { headers, body };
}

function decodeBody(body, headers) {
  const cte = (headers['content-transfer-encoding'] ?? '').toLowerCase();
  const cs = (headers['content-type'] ?? '').match(/charset="?([^";]+)/i)?.[1] ?? 'utf-8';
  let buf;
  if (cte === 'base64') buf = Buffer.from(body.replace(/\s+/g, ''), 'base64');
  else if (cte === 'quoted-printable') buf = Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
  else return body;
  try { return new TextDecoder(cs.toLowerCase()).decode(buf); } catch { return buf.toString('utf8'); }
}

function textOf(body, headers, depth = 0) {
  const ct = headers['content-type'] ?? 'text/plain';
  const boundary = ct.match(/boundary="?([^";]+)"?/i)?.[1];
  if (/^multipart\//i.test(ct) && boundary && depth < 5) {
    const parts = body.split('--' + boundary).slice(1).filter((p) => !p.startsWith('--'));
    const parsed = parts.map((p) => splitHead(p.replace(/^\r?\n/, '')));
    const plain = parsed.find((p) => /^text\/plain/i.test(p.headers['content-type'] ?? 'text/plain'));
    if (plain) return textOf(plain.body, plain.headers, depth + 1);
    for (const p of parsed) { const t = textOf(p.body, p.headers, depth + 1); if (t) return t; }
    return '';
  }
  if (/^text\/html/i.test(ct)) return decodeBody(body, headers).replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  if (/^text\//i.test(ct)) return decodeBody(body, headers);
  return '';
}

/** "Isaac Cho <isaac@x.com>, b@y.com" -> [{name, email}] */
export function addresses(s) {
  return decodeWords(s ?? '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((a) => a.trim()).filter(Boolean).map((a) => {
    const m = a.match(/^(.*?)\s*<([^>]+)>$/);
    return m ? { name: m[1].replace(/^"|"$/g, '').trim() || null, email: m[2].trim().toLowerCase() } : { name: null, email: a.toLowerCase() };
  });
}

/** Parse one .eml into the shape the rules use. */
export function parseEml(raw, id = null) {
  const { headers, body } = splitHead(raw);
  const from = addresses(headers.from)[0] ?? { name: null, email: null };
  const refs = (headers.references ?? '').match(/<[^>]+>/g) ?? [];
  return {
    id: id ?? headers['message-id'] ?? null,
    thread: refs[0] ?? headers['in-reply-to'] ?? headers['message-id'] ?? null,
    from_name: from.name, from_email: from.email, from_title: null,
    to: addresses(headers.to), cc: addresses(headers.cc),
    subject: decodeWords(headers.subject ?? '').trim(),
    received: headers.date ? new Date(headers.date).toISOString() : null,
    bulk: !!headers['list-unsubscribe'] || /bulk|list/i.test(headers.precedence ?? ''),
    body: textOf(body, headers).slice(0, 8000),
  };
}

export function readFolder(dir, sinceMs) {
  if (!fs.existsSync(dir)) throw new Error(`Mail folder not found: ${dir}. Create it or fix folder in config/mail.yaml.`);
  return fs.readdirSync(dir).filter((f) => /\.eml$/i.test(f)).flatMap((f) => {
    const file = path.join(dir, f);
    try {
      const m = parseEml(fs.readFileSync(file, 'utf8'), 'eml:' + f);
      return !sinceMs || !m.received || Date.parse(m.received) >= sinceMs ? [m] : [];
    } catch { return []; }
  });
}

const OUTLOOK_HELP = {
  NEW_OUTLOOK: 'You are using the new Outlook app, which other programs cannot read. Either turn on classic Outlook (the "New Outlook" switch at the top right of Outlook), or set source: folder in config/mail.yaml and save mail into that folder.',
  NO_OUTLOOK: 'Classic Outlook is not installed on this PC. Set source: folder in config/mail.yaml, or install classic Outlook.',
  START: 'Outlook would not open for Relay. Open classic Outlook, wait for it to finish loading, then try again. If Outlook asked whether to allow access, choose Allow.',
  FOLDER: 'Fix mailbox_folder in config/mail.yaml (Inbox, or the name of a folder inside or beside your Inbox).',
};

/**
 * Run one of Relay's read-only Outlook scripts with Windows PowerShell and parse its JSON.
 * The scripts report known problems as "RELAY:CODE:message" on stderr.
 */
export function runOutlookScript(script, args, { timeoutSec = 180, slow = 'Is Outlook open and finished loading?' } = {}) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Reading Outlook needs classic Outlook on Windows.'));
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true });
    let out = '', err = '';
    ps.stdout.setEncoding('utf8'); ps.stdout.on('data', (c) => { out += c; });
    ps.stderr.setEncoding('utf8'); ps.stderr.on('data', (c) => { err += c; });
    const t = setTimeout(() => { ps.kill(); reject(new Error(`Outlook did not answer within ${timeoutSec} seconds. ${slow}`)); }, timeoutSec * 1000);
    ps.on('error', (e) => { clearTimeout(t); reject(new Error('Could not start Windows PowerShell: ' + e.message)); });
    ps.on('close', (code) => {
      clearTimeout(t);
      if (code !== 0) {
        const m = err.match(/RELAY:([A-Z_]+):(.*)/);
        if (m) return reject(new Error(`${m[2].trim()} ${OUTLOOK_HELP[m[1]] ?? ''}`.trim()));
        const first = err.trim().split(/\r?\n/).find((l) => l.trim()) ?? 'exit ' + code;
        return reject(new Error('Could not read Outlook: ' + first));
      }
      try { resolve(JSON.parse(out.replace(/^\uFEFF/, '').trim() || '{}')); }
      catch { reject(new Error('Outlook returned something Relay could not read.')); }
    });
  });
}

/** Classic Outlook on Windows, through scripts/outlook-mail.ps1 (read-only). Resolves { me, folder, messages }. */
export async function readOutlook({ script, folder = 'Inbox', days = 3, max = 250, timeoutSec = 180 }) {
  if (process.platform !== 'win32') throw new Error('Reading Outlook needs classic Outlook on Windows. On this computer, use source: folder.');
  const r = await runOutlookScript(script, ['-Folder', folder, '-Days', String(days), '-Max', String(max)],
    { timeoutSec, slow: 'Is it open and finished loading? Lower lookback_days in config/mail.yaml if your Inbox is very busy.' });
  return { me: r.me ?? {}, folder: r.folder ?? folder, messages: [].concat(r.messages ?? []) };
}

/** Read mail from the source config/mail.yaml names. Resolves { me, folder, messages }. */
export async function readMail(mc, root) {
  const days = Number(mc.lookback_days ?? 3);
  if ((mc.source ?? 'outlook') === 'folder') {
    const dir = path.resolve(expandHome(mc.folder ?? '~/RelayMail'));
    return { me: {}, folder: dir, messages: readFolder(dir, Date.now() - days * 864e5) };
  }
  return readOutlook({ script: path.join(root, 'scripts', 'outlook-mail.ps1'), folder: mc.mailbox_folder ?? 'Inbox', days,
    max: Number(mc.max_messages ?? 250), timeoutSec: Number(mc.timeout_seconds ?? 180) });
}

// ---------- rules ----------

const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const threadKey = (m) => m.thread || 'subj:' + norm(m.subject).replace(/^((re|fw|fwd|aw|sv)\s*:\s*)+/i, '');

/** Which client a message is from, or null. */
export function clientOf(m, clients = []) {
  const email = norm(m.from_email), name = norm(m.from_name);
  const domain = email.split('@')[1] ?? '';
  for (const c of clients ?? []) {
    if ((c.domains ?? []).some((d) => domain === norm(d) || domain.endsWith('.' + norm(d)))) return c.name;
    if ((c.people ?? []).some((p) => norm(p) === email || (name && norm(p) === name))) return c.name;
  }
  return null;
}

/**
 * Decide whether a message becomes a task.
 * ctx: { me: {names, emails, title}, people: [{id,name,direction,role}], mailCfg, orgCfg, muted: Set(email|name) }
 * Returns { task: bool, why, who, person, client, senior } or { task: false, skip }.
 */
export function judge(m, ctx) {
  const { me, people = [], mailCfg = {}, orgCfg = {}, muted = new Set() } = ctx;
  const from = norm(m.from_email), fromName = norm(m.from_name);
  if (me.emails.some((e) => norm(e) === from)) return { task: false, skip: 'from you' };
  const sk = mailCfg.skip ?? {};
  if (m.bulk) return { task: false, skip: 'mailing list' };
  if ((sk.senders ?? []).some((s) => from.includes(norm(s)))) return { task: false, skip: 'automated sender' };
  if ((sk.subjects ?? []).some((s) => norm(m.subject).includes(norm(s)))) return { task: false, skip: 'subject' };
  if (muted.has(from) || (fromName && muted.has(fromName))) return { task: false, skip: 'you marked this sender not a priority' };

  // A card may hold just a first name ("Isaac"): match the sender's first name if only one card fits.
  const first = fromName.split(' ')[0];
  const loose = people.filter((p) => !norm(p.name).includes(' ') && norm(p.name) === first);
  const person = people.find((p) => norm(p.name) === fromName || (p.email && norm(p.email) === from)) ?? (loose.length === 1 ? loose[0] : null);
  const client = clientOf(m, mailCfg.clients);
  let senior = null;
  if (person?.direction === 'upward') senior = person.role ? `${person.role}` : 'above you in your org chart';
  else if (mailCfg.senior_by_title !== false && m.from_title) {
    const a = titleLevel(m.from_title, orgCfg), b = titleLevel(me.title, orgCfg);
    if (a != null && b != null && a - b >= 10) senior = m.from_title;
  }
  if (!senior && !client) return { task: false, skip: 'not senior, not a client' };

  // Addressed to you: in To, or named in the body. CC alone is not enough.
  const inTo = (m.to ?? []).some((a) => me.emails.some((e) => norm(e) === a.email) || me.names.some((n) => norm(n) === norm(a.name)));
  const named = me.names.some((n) => n && new RegExp(`(^|[^\\w])@?${escRe(n)}\\b`, 'i').test(m.body ?? ''));
  if (!inTo && !named) return { task: false, skip: 'only copied' };

  const who = m.from_name || m.from_email;
  const tag = [senior, client ? `client: ${client}` : null].filter(Boolean).join(', ');
  return { task: true, who, person, client, senior, why: `${who} (${tag}) emailed you${inTo ? '' : ' and named you'}` };
}

const ASK = /\b(can|could|would|will) you\b|\bplease\b|\bneed (you|your)\b|\blet me know\b|\bby (mon|tue|wed|thu|fri|sat|sun|eod|end of|tomorrow|today|next)\w*/i;

/** The ask in a message: first sentence that asks something of you, before any quoted reply. */
export function extractAsk(m) {
  const fresh = String(m.body ?? '').split(/\r?\n(?:-{2,}\s*Original Message|On .{5,80} wrote:|From: .+\r?\nSent: |_{10,})/i)[0];
  // Links, tracking URLs, inline images and bare addresses are not sentences.
  const unlink = (l) => l.replace(/<?\b(https?:\/\/|www\.)[^\s>]+>?/gi, ' ').replace(/<?mailto:[^\s>]+>?/gi, ' ')
    .replace(/\[cid:[^\]]*\]/gi, ' ').replace(/<[^\s<>@]+@[^\s<>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const lines = fresh.split(/\r?\n/)
    .filter((l) => !/^\s*>/.test(l) && !/^\s*(caution|external( email)?|\[external\])\b/i.test(l))
    .map(unlink).filter(Boolean)
    // A greeting or short line ("Micah," / "See below") ends its own sentence; long lines may wrap.
    .map((l) => (/[,:;]$/.test(l) || (l.length < 60 && !/[.!?]$/.test(l)) ? l + '\u0001' : l))
    .join(' ');
  const sentences = (lines.match(/[^.!?\u0001]+[.!?]?/g) ?? []).map((x) => x.replace(/\u0001/g, ''));
  const wordy = (s) => (s.match(/[A-Za-z]{2,}/g) ?? []).length >= 3 && !/[\/=#]{1}\S*[\/=#]/.test(s);
  const hit = sentences.map((s) => s.trim()).find((s) => s.length > 8 && wordy(s) && (s.endsWith('?') || ASK.test(s)));
  // Drop a greeting or @mention at the front: "Hello J, could you…" -> "Could you…"
  let pick = hit ? hit.replace(/^((hi|hello|hey|dear|team|all)\b[^,]{0,30},\s*)+/i, '').replace(/^(@[\w.-]+[,:]?\s+)+/, '') : null;
  if (pick) pick = pick[0].toUpperCase() + pick.slice(1);
  return pick ? (pick.length > 140 ? pick.slice(0, 139) + '…' : pick) : null;
}
